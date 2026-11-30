import { describe, expect, it } from 'vitest';
import { OBS_SEVERITIES, OBS_TYPES } from '../shared/domain';
import { all, get, run, type DB } from '../server/db/connection';
import { addDays } from '../server/lib/dates';
import { deliverableAction } from '../server/repositories/deliverables';
import { createObservation, observationAction } from '../server/repositories/observations';
import { createTransaction } from '../server/repositories/transactions';
import { runDailyDigest } from '../server/telegram/digest';
import { handleUpdate } from '../server/telegram/dispatcher';
import { daysText, dueLine, TEXT } from '../server/telegram/format';
import { deliverOutbox, renderOutbox } from '../server/telegram/outbox';
import { CHAT_TAKEN, createLinkCode, setTelegramPrefs } from '../server/telegram/service';
import { FakeTelegramTransport, type TelegramDeps } from '../server/telegram/transport';
import { ctxFor, seededDb } from './helpers';

/** End-to-end bot tests: only handleUpdate + a fake transport, no network. */

const MONEY = /\b(amount|penalty|currency)\b|ريال|غرامة|مبلغ/i;

function setup(opts: Partial<TelegramDeps> = {}) {
  const db = seededDb();
  const transport = new FakeTelegramTransport();
  const deps: TelegramDeps = {
    db,
    transport,
    now: () => new Date('2026-11-29T09:00:00.000Z'),
    publicUrl: 'http://localhost:4173',
    detail: 'full',
    ...opts,
  };
  let seq = 1000;
  const msg = (chatId: string, text: string) =>
    handleUpdate(deps, { message: { message_id: seq++, text, chat: { id: chatId, type: 'private' }, from: { username: 'tester', first_name: 'مختبر' } } });
  const press = (chatId: string, data: string, messageId = 1) =>
    handleUpdate(deps, { callback_query: { id: `cb-${seq++}`, data, message: { message_id: messageId, chat: { id: chatId, type: 'private' } } } });
  const userId = (username: string) => get<{ id: number }>(db, 'SELECT id FROM users WHERE username = ?', [username])!.id;
  const link = async (username: string, chatId: string) => {
    const code = createLinkCode(db, ctxFor(db, username).user);
    await msg(chatId, `/start ${code.code}`);
  };
  const outbox = (uid: number) => all<{ kind: string; record_type: string; record_id: number; payload_json: string }>(db, 'SELECT kind, record_type, record_id, payload_json FROM telegram_outbox WHERE user_id = ?', [uid]);
  return { db, transport, deps, msg, press, userId, link, outbox };
}

function buttonsOf(markup: unknown): string[] {
  const m = markup as { inline_keyboard?: { callback_data?: string; url?: string }[][] } | undefined;
  return (m?.inline_keyboard ?? []).flat().map((b) => b.callback_data ?? `url:${b.url}`);
}

function txIdForSite(db: DB, site: string): number {
  return get<{ id: number }>(db, `SELECT id FROM transactions WHERE site_id = ? AND status <> 'completed' ORDER BY id LIMIT 1`, [site])!.id;
}

describe('linking and unlinked chats', () => {
  it('links through /start <code> and greets with the role', async () => {
    const t = setup();
    await t.link('supervisor.x', 'c-sup');
    expect(t.transport.last()?.text).toContain('تم ربط حسابك');
    expect(t.transport.last()?.text).toContain('مشرف الطرف الأول');
    expect(get(t.db, 'SELECT 1 AS ok FROM telegram_links WHERE chat_id = ?', ['c-sup'])).toBeTruthy();
  });

  it('gives an unlinked chat only the generic message, for text, commands and callbacks', async () => {
    const t = setup();
    await t.msg('c-stranger', '/tasks');
    await t.msg('c-stranger', 'مرحبا');
    await t.msg('c-stranger', '/start');
    expect(t.transport.sent.map((s) => s.text)).toEqual([TEXT.notLinked, TEXT.notLinked, TEXT.notLinked]);
    await t.press('c-stranger', `tx:${txIdForSite(t.db, 'X')}`);
    expect(t.transport.sent).toHaveLength(3);
    expect(t.transport.callbacks.at(-1)?.text).toBe(TEXT.notLinked);
  });

  it('rejects a bad code without revealing anything', async () => {
    const t = setup();
    await t.msg('c-x', '/start not-a-real-code');
    expect(t.transport.last()?.text).toBe(TEXT.linkFailed);
  });

  it('ignores group chats', async () => {
    const t = setup();
    await handleUpdate(t.deps, { message: { message_id: 1, text: '/tasks', chat: { id: -100, type: 'group' } } });
    expect(t.transport.sent).toHaveLength(0);
  });

  it('/unlink removes the link and audits it with channel telegram', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    await t.msg('c-exec', '/unlink');
    expect(t.transport.last()?.text).toBe(TEXT.unlinked);
    expect(get(t.db, 'SELECT 1 AS ok FROM telegram_links WHERE chat_id = ?', ['c-exec'])).toBeUndefined();
    const audit = get<{ channel: string }>(t.db, `SELECT channel FROM audit_log WHERE record_type = 'telegram_link' AND action = 'unlink' ORDER BY id DESC LIMIT 1`);
    expect(audit?.channel).toBe('telegram');
  });
});

describe('scope and permission enforcement through the bot', () => {
  it('executor (scope X, Y) cannot open or act on a Z transaction via forged callbacks', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    const zId = txIdForSite(t.db, 'Z');
    const zRef = get<{ ref: string }>(t.db, 'SELECT ref FROM transactions WHERE id = ?', [zId])!.ref;
    const before = t.transport.sent.length;
    for (const data of [`tx:${zId}`, `ta:${zId}:close`, `ta:${zId}:reply`, `ts:${zId}:awaiting_reply`, `tt:${zId}:1`]) {
      await t.press('c-exec', data);
      expect(t.transport.callbacks.at(-1)?.text).toBe(TEXT.noAccess);
    }
    expect(t.transport.sent.length).toBe(before);
    expect(JSON.stringify(t.transport.sent)).not.toContain(zRef);
  });

  it('executor cannot open or act on another user\'s record inside his own site via forged callbacks', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    const execId = t.userId('executor.demo');
    const other = createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: 'مهمة مشرفة الموقع', type: 'task', site_id: 'X', owner_id: t.userId('supervisor.x'), due_date: '2026-12-02' });
    const obs = get<{ id: number }>(
      t.db,
      `SELECT id FROM observations WHERE site_id = 'X' AND status <> 'closed' AND COALESCE(follow_up_user_id, 0) <> ? AND created_by <> ? LIMIT 1`,
      [execId, execId],
    );
    const before = t.transport.sent.length;
    const forged = [`tx:${other.id}`, `ta:${other.id}:reply`, `ta:${other.id}:close`, `ts:${other.id}:under_review`, ...(obs ? [`ob:${obs.id}`, `oa:${obs.id}:reply`] : [])];
    for (const data of forged) {
      await t.press('c-exec', data);
      expect(t.transport.callbacks.at(-1)?.text).toBe(TEXT.noAccess);
    }
    expect(t.transport.sent.length).toBe(before);
    expect(get(t.db, 'SELECT 1 AS ok FROM telegram_sessions WHERE chat_id = ?', ['c-exec'])).toBeUndefined();
    expect(get<{ status: string }>(t.db, 'SELECT status FROM transactions WHERE id = ?', [other.id])!.status).toBe('assigned');
  });

  it('executor cannot start /new', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    await t.msg('c-exec', '/new');
    expect(t.transport.last()?.text).toBe(TEXT.newNoPermission);
    expect(get(t.db, 'SELECT 1 AS ok FROM telegram_sessions WHERE chat_id = ?', ['c-exec'])).toBeUndefined();
  });

  it('executor cannot transfer even his own task, and sees no transfer button', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    const execId = t.userId('executor.demo');
    const task = createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: 'مهمة المنفذ', type: 'task', site_id: 'X', owner_id: execId, due_date: '2026-12-02' });
    await t.press('c-exec', `tx:${task.id}`, 4);
    expect(buttonsOf(t.transport.last()?.markup)).not.toContain(`ta:${task.id}:transfer`);
    await t.press('c-exec', `ta:${task.id}:transfer`, 4);
    expect(t.transport.callbacks.at(-1)?.text).toBe(TEXT.notAllowed);
    await t.press('c-exec', `tt:${task.id}:${t.userId('supervisor.x')}`, 4);
    expect(t.transport.callbacks.at(-1)?.text).toBe(TEXT.notAllowed);
    expect(get<{ owner_id: number }>(t.db, 'SELECT owner_id FROM transactions WHERE id = ?', [task.id])!.owner_id).toBe(execId);
  });

  it('approver has no way to approve through Telegram', async () => {
    const t = setup();
    await t.link('approver.demo', 'c-appr');
    const d = get<{ id: number; status: string }>(t.db, `SELECT id, status FROM deliverables ORDER BY id LIMIT 1`)!;
    for (const data of [`approve:${d.id}`, `da:${d.id}:approve`, `dl:${d.id}:approve`, `ta:${d.id}:approve`]) {
      await t.press('c-appr', data);
      expect(t.transport.callbacks.at(-1)?.text).toBe(TEXT.notAllowed);
    }
    expect(get<{ status: string }>(t.db, 'SELECT status FROM deliverables WHERE id = ?', [d.id])!.status).toBe(d.status);
  });
});

describe('new task flow (/new)', () => {
  it('supervisor creates and assigns a task step by step', async () => {
    const t = setup();
    await t.link('supervisor.x', 'c-sup');
    await t.link('executor.demo', 'c-exec');
    const execId = t.userId('executor.demo');
    const supId = t.userId('supervisor.x');

    await t.msg('c-sup', '/new');
    expect(t.transport.last()?.text).toBe(TEXT.askSubject);
    await t.msg('c-sup', 'ab');
    expect(t.transport.last()?.text).toBe(TEXT.badSubject);
    await t.msg('c-sup', 'تجهيز تقرير الصيانة الأسبوعي');
    const siteButtons = buttonsOf(t.transport.last()?.markup);
    expect(siteButtons).toContain('nw:site:X');
    expect(siteButtons).not.toContain('nw:site:Y'); // supervisor.x is scoped to X

    await t.press('c-sup', 'nw:site:Y');
    expect(t.transport.callbacks.at(-1)?.text).toBe('الموقع خارج نطاقك.');
    await t.press('c-sup', 'nw:site:X');
    expect(buttonsOf(t.transport.last()?.markup)).toContain(`nw:own:${execId}`);
    await t.press('c-sup', `nw:own:${execId}`);
    await t.press('c-sup', 'nw:due:999');
    expect(t.transport.callbacks.at(-1)?.text).toBe(TEXT.notAllowed);
    await t.msg('c-sup', '01/01/2020');
    expect(t.transport.last()?.text).toBe(TEXT.badDue);
    await t.press('c-sup', 'nw:due:3');
    await t.press('c-sup', 'nw:pri:high');
    await t.msg('c-sup', 'رفع التقرير قبل نهاية الأسبوع');
    expect(t.transport.last()?.text).toContain('مراجعة المهمة');
    await t.press('c-sup', 'nw:ok');

    const task = get<{ id: number; ref: string; subject: string; site_id: string; owner_id: number; due_date: string; priority: string; type: string; created_by: number; next_step: string }>(
      t.db,
      `SELECT * FROM transactions WHERE subject = 'تجهيز تقرير الصيانة الأسبوعي'`,
    )!;
    expect(task).toMatchObject({ site_id: 'X', owner_id: execId, priority: 'high', type: 'task', created_by: supId, next_step: 'رفع التقرير قبل نهاية الأسبوع' });
    expect(task.due_date).toBe(addDays('2026-11-29', 3));
    const audit = get<{ channel: string }>(t.db, `SELECT channel FROM audit_log WHERE record_type = 'transaction' AND record_id = ? AND action = 'create'`, [task.id]);
    expect(audit?.channel).toBe('telegram');
    expect(t.outbox(execId).filter((o) => o.kind === 'assign' && o.record_id === task.id)).toHaveLength(1);
    expect(t.outbox(supId)).toHaveLength(0);
    expect(get(t.db, 'SELECT 1 AS ok FROM telegram_sessions WHERE chat_id = ?', ['c-sup'])).toBeUndefined();

    // Delivery renders the card for the recipient with only his allowed actions.
    const delivered = await deliverOutbox(t.deps, 0);
    expect(delivered).toBeGreaterThanOrEqual(1);
    const toExec = t.transport.sent.filter((s) => s.chatId === 'c-exec' && s.text.includes(task.ref));
    expect(toExec[0]?.text).toContain('📌 لديك مهمة جديدة مسندة إليك');
    const execButtons = buttonsOf(toExec[0]?.markup);
    expect(execButtons).toEqual(expect.arrayContaining([`ta:${task.id}:reply`, `ta:${task.id}:close`]));
    expect(execButtons).not.toContain(`ta:${task.id}:transfer`);
    expect(execButtons.some((b) => b.startsWith('url:'))).toBe(false); // localhost links can't be URL buttons
    expect(toExec[0]?.text).toContain('المنصة: http://localhost:4173/transactions?open=');
  });

  it('cancel clears the flow', async () => {
    const t = setup();
    await t.link('supervisor.all', 'c-sup');
    await t.msg('c-sup', '/new');
    await t.press('c-sup', 'x');
    expect(get(t.db, 'SELECT 1 AS ok FROM telegram_sessions WHERE chat_id = ?', ['c-sup'])).toBeUndefined();
    await t.press('c-sup', 'nw:site:X');
    expect(t.transport.callbacks.at(-1)?.text).toBe(TEXT.expired);
  });

  it('a menu command abandons an unfinished flow', async () => {
    const t = setup();
    await t.link('supervisor.all', 'c-sup');
    await t.msg('c-sup', '/new');
    await t.msg('c-sup', '/tasks');
    expect(get(t.db, 'SELECT 1 AS ok FROM telegram_sessions WHERE chat_id = ?', ['c-sup'])).toBeUndefined();
  });
});

describe('task actions and notifications', () => {
  it('reply and close from the card notify the creator, never the actor', async () => {
    const t = setup();
    await t.link('supervisor.all', 'c-sup');
    await t.link('executor.demo', 'c-exec');
    const execId = t.userId('executor.demo');
    const supId = t.userId('supervisor.all');
    const task = createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: 'متابعة عقد النظافة', type: 'task', site_id: 'X', owner_id: execId, due_date: '2026-12-02' });
    run(t.db, 'DELETE FROM telegram_outbox');

    await t.msg('c-exec', '/tasks');
    expect(buttonsOf(t.transport.last()?.markup)).toContain(`tx:${task.id}`);
    await t.press('c-exec', `tx:${task.id}`, 77);
    expect(t.transport.last()?.edited).toBe(true);
    await t.press('c-exec', `ta:${task.id}:reply`, 77);
    expect(t.transport.last()?.text).toBe(TEXT.askReply);
    await t.msg('c-exec', 'تم التواصل مع المقاول');
    expect(t.transport.sent.some((s) => s.text === TEXT.replied)).toBe(true);
    expect(t.outbox(supId).filter((o) => o.kind === 'reply')).toHaveLength(1);

    await t.press('c-exec', `ta:${task.id}:status`, 77);
    expect(buttonsOf(t.transport.last()?.markup)).toContain(`ts:${task.id}:awaiting_reply`);
    await t.press('c-exec', `ts:${task.id}:awaiting_reply`, 77);
    expect(get<{ status: string }>(t.db, 'SELECT status FROM transactions WHERE id = ?', [task.id])!.status).toBe('awaiting_reply');

    await t.press('c-exec', `ta:${task.id}:close`, 77);
    await t.msg('c-exec', 'أنجزت المعالجة');
    expect(get<{ status: string }>(t.db, 'SELECT status FROM transactions WHERE id = ?', [task.id])!.status).toBe('completed');
    expect(t.outbox(supId).filter((o) => o.kind === 'reply')).toHaveLength(2);
    expect(t.outbox(execId)).toHaveLength(0);

    await deliverOutbox(t.deps, 0);
    const toSup = t.transport.sent.filter((s) => s.chatId === 'c-sup').map((s) => s.text);
    expect(toSup.some((x) => x.includes('✅ أُغلقت معاملة تتابعها'))).toBe(true);
  });

  it('supervisor transfers a task to another eligible user', async () => {
    const t = setup();
    await t.link('supervisor.all', 'c-sup');
    const execId = t.userId('executor.demo');
    const task = createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: 'نقل مسؤولية', type: 'task', site_id: 'X', owner_id: t.userId('supervisor.x'), due_date: '2026-12-05' });
    await t.press('c-sup', `ta:${task.id}:transfer`, 5);
    expect(buttonsOf(t.transport.last()?.markup)).toContain(`tt:${task.id}:${execId}`);
    await t.press('c-sup', `tt:${task.id}:${execId}`, 5);
    expect(get<{ owner_id: number }>(t.db, 'SELECT owner_id FROM transactions WHERE id = ?', [task.id])!.owner_id).toBe(execId);
    // executor is scoped to X and Y: transferring a Z task to him must be refused
    const zTask = createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: 'مهمة Z', type: 'task', site_id: 'Z', owner_id: t.userId('supervisor.all'), due_date: '2026-12-05' });
    await t.press('c-sup', `tt:${zTask.id}:${execId}`, 6);
    expect(t.transport.callbacks.at(-1)?.text).toBe('المستخدم المختار غير متاح لهذا الموقع.');
  });

  it('prefs off → no outbox row', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    const execId = t.userId('executor.demo');
    setTelegramPrefs(t.db, ctxFor(t.db, 'executor.demo').user, { notify_assign: false });
    createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: 'بدون إشعار', type: 'task', site_id: 'X', owner_id: execId, due_date: '2026-12-02' });
    expect(t.outbox(execId)).toHaveLength(0);
    setTelegramPrefs(t.db, ctxFor(t.db, 'executor.demo').user, { notify_assign: true });
    createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: 'مع إشعار', type: 'task', site_id: 'X', owner_id: execId, due_date: '2026-12-02' });
    expect(t.outbox(execId)).toHaveLength(1);
  });

  it('unlinked users get no outbox rows', async () => {
    const t = setup();
    const execId = t.userId('executor.demo');
    createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: 'غير مربوط', type: 'task', site_id: 'X', owner_id: execId, due_date: '2026-12-02' });
    expect(t.outbox(execId)).toHaveLength(0);
  });
});

describe('observations through the bot', () => {
  it('assignment notifies the responsible user, who replies with the corrective action', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    await t.link('approver.demo', 'c-appr');
    const execId = t.userId('executor.demo');
    const obs = get<{ id: number }>(t.db, `SELECT id FROM observations WHERE site_id = 'X' AND status IN ('open','reopened') ORDER BY id LIMIT 1`)!;
    observationAction(ctxFor(t.db, 'supervisor.all'), obs.id, 'assign', { follow_up_user_id: execId, due_date: '2026-12-03' });
    expect(t.outbox(execId).filter((o) => o.record_type === 'observation' && o.record_id === obs.id)).toHaveLength(1);

    await deliverOutbox(t.deps, 0);
    const card = t.transport.sent.find((s) => s.chatId === 'c-exec' && s.text.includes('📍 لديك ملاحظة مسندة إليك'));
    expect(buttonsOf(card?.markup)).toContain(`oa:${obs.id}:reply`);

    await t.press('c-appr', `oa:${obs.id}:reply`);
    expect(t.transport.callbacks.at(-1)?.text).toBe(TEXT.notAllowed);

    await t.msg('c-exec', '/observations');
    expect(buttonsOf(t.transport.last()?.markup)).toContain(`ob:${obs.id}`);
    await t.press('c-exec', `oa:${obs.id}:reply`, 9);
    await t.msg('c-exec', 'تم استبدال الإنارة التالفة');
    expect(t.transport.sent.some((s) => s.text === TEXT.obsReplied)).toBe(true);
    const after = get<{ status: string; second_party_reply: string }>(t.db, 'SELECT status, second_party_reply FROM observations WHERE id = ?', [obs.id])!;
    expect(after).toEqual({ status: 'replied', second_party_reply: 'تم استبدال الإنارة التالفة' });
  });
});

describe('deliverable notifications are link-only', () => {
  it('receipt notifies the reviewer, forwarding notifies the approver, with no action buttons', async () => {
    const t = setup();
    // Seeded reviewer is supervisor.all; the receipt is recorded by the approver so the reviewer is not the actor.
    const pending = get<{ id: number; reviewer_id: number }>(t.db, `SELECT id, reviewer_id FROM deliverables WHERE status IN ('pending','returned') AND reviewer_id IS NOT NULL ORDER BY id LIMIT 1`)!;
    const received = get<{ id: number; approver_id: number }>(t.db, `SELECT id, approver_id FROM deliverables WHERE status IN ('received','under_review') AND approver_id IS NOT NULL ORDER BY id LIMIT 1`)!;
    const reviewer = get<{ username: string }>(t.db, 'SELECT username FROM users WHERE id = ?', [pending.reviewer_id])!.username;
    await t.link(reviewer, 'c-rev');
    await t.link('approver.demo', 'c-appr');

    deliverableAction(ctxFor(t.db, 'approver.demo'), pending.id, 'receive', {});
    // Exactly one notice for the reviewer: the auto-created review transaction does not add a second "assign" message.
    expect(t.outbox(pending.reviewer_id)).toEqual([expect.objectContaining({ kind: 'review', record_type: 'deliverable', record_id: pending.id })]);
    deliverableAction(ctxFor(t.db, 'supervisor.all'), received.id, 'forward', { review_notes: 'مطابق' });
    expect(t.outbox(received.approver_id)).toEqual([expect.objectContaining({ kind: 'approval', record_type: 'deliverable', record_id: received.id })]);

    const r = renderOutbox(t.deps, { user_id: pending.reviewer_id, kind: 'review', record_type: 'deliverable', record_id: pending.id });
    expect(r?.text).toContain('📄 مخرج مستلم بانتظار مراجعتك');
    const m = renderOutbox(t.deps, { user_id: received.approver_id, kind: 'approval', record_type: 'deliverable', record_id: received.id });
    expect(m?.text).toContain('📄 مخرج بانتظار اعتمادك');
    expect(m?.text).toContain('المراجعة والاعتماد من المنصة فقط');
    expect(buttonsOf(m?.markup).filter((b) => !b.startsWith('url:'))).toEqual([]);
  });

  it('uses a URL button when the platform has a public address', async () => {
    const t = setup({ publicUrl: 'https://mutaba.example.sa' });
    const d = get<{ id: number; approver_id: number }>(t.db, `SELECT id, approver_id FROM deliverables WHERE approver_id IS NOT NULL ORDER BY id LIMIT 1`)!;
    const m = renderOutbox(t.deps, { user_id: d.approver_id, kind: 'approval', record_type: 'deliverable', record_id: d.id });
    expect(buttonsOf(m?.markup)).toEqual([`url:https://mutaba.example.sa/deliverables?open=${d.id}`]);
  });
});

describe('daily digest', () => {
  it('runs at 08:00 Riyadh once per day', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: 'مستحقة اليوم', type: 'task', site_id: 'X', owner_id: t.userId('executor.demo'), due_date: '2026-11-29' });
    let now = new Date('2026-11-29T04:30:00.000Z'); // 07:30 Riyadh
    t.deps.now = () => now;
    expect(await runDailyDigest(t.deps)).toBe(false);
    now = new Date('2026-11-29T05:05:00.000Z'); // 08:05 Riyadh
    expect(await runDailyDigest(t.deps)).toBe(true);
    const digests = t.transport.sent.filter((s) => s.chatId === 'c-exec' && s.text.startsWith('☀️ ملخصك اليومي'));
    expect(digests).toHaveLength(1);
    expect(digests[0]!.text).toContain('مستحقة اليوم');
    now = new Date('2026-11-29T15:00:00.000Z');
    expect(await runDailyDigest(t.deps)).toBe(false);
    now = new Date('2026-11-30T05:01:00.000Z'); // next day 08:01
    expect(await runDailyDigest(t.deps)).toBe(true);
  });

  it('respects notify_digest', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    setTelegramPrefs(t.db, ctxFor(t.db, 'executor.demo').user, { notify_digest: false });
    t.deps.now = () => new Date('2026-11-29T06:00:00.000Z');
    await runDailyDigest(t.deps);
    expect(t.transport.sent.filter((s) => s.text.startsWith('☀️'))).toHaveLength(0);
  });
});

describe('minimal mode and content safety', () => {
  it('never sends subject text in minimal mode', async () => {
    const t = setup({ detail: 'minimal' });
    await t.link('executor.demo', 'c-exec');
    await t.link('supervisor.all', 'c-sup');
    const secret = 'موضوع-سري-123';
    const task = createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: secret, type: 'task', site_id: 'X', owner_id: t.userId('executor.demo'), due_date: '2026-11-29', next_step: 'خطوة-سرية-456' });
    await deliverOutbox(t.deps, 0);
    await t.msg('c-exec', '/tasks');
    await t.press('c-exec', `tx:${task.id}`, 3);
    await t.msg('c-sup', '/overdue');
    await t.msg('c-sup', '/new');
    await t.msg('c-sup', 'موضوع-سري-آخر');
    t.deps.now = () => new Date('2026-11-29T06:00:00.000Z');
    await runDailyDigest(t.deps);
    const everything = JSON.stringify(t.transport.sent);
    expect(everything).not.toContain(secret);
    expect(everything).not.toContain('خطوة-سرية-456');
    expect(everything).not.toContain('موضوع-سري-آخر');
    expect(everything).toContain(task.ref);
    const payloads = all<{ payload_json: string }>(t.db, 'SELECT payload_json FROM telegram_outbox');
    expect(JSON.stringify(payloads)).not.toContain(secret);
  });

  it('no money keys or words in any bot message', async () => {
    const t = setup();
    await t.link('supervisor.all', 'c-sup');
    await t.link('executor.demo', 'c-exec');
    await t.link('leader.demo', 'c-lead');
    for (const [chat, cmds] of [
      ['c-sup', ['/tasks', '/overdue', '/observations', '/help', '/menu']],
      ['c-exec', ['/tasks', '/overdue', '/observations']],
      ['c-lead', ['/overdue', '/tasks']],
    ] as const) {
      for (const c of cmds) await t.msg(chat, c);
    }
    for (const id of all<{ id: number }>(t.db, `SELECT id FROM transactions WHERE status <> 'completed' LIMIT 15`)) await t.press('c-sup', `tx:${id.id}`);
    expect(JSON.stringify(t.transport.sent)).not.toMatch(MONEY);
  });
});

/* ───────── Review fixes ───────── */

describe('link codes through the bot', () => {
  it('a code links once only; a second chat using it gets the generic failure', async () => {
    const t = setup();
    const code = createLinkCode(t.db, ctxFor(t.db, 'executor.demo').user).code;
    await t.msg('c-1', `/start ${code}`);
    expect(t.transport.last()?.text).toContain('تم ربط حسابك');
    await t.msg('c-2', `/start ${code}`);
    expect(t.transport.last()?.text).toBe(TEXT.linkFailed);
    expect(get(t.db, 'SELECT 1 AS ok FROM telegram_links WHERE chat_id = ?', ['c-2'])).toBeUndefined();
  });

  it('an expired code is rejected', async () => {
    const t = setup();
    const code = createLinkCode(t.db, ctxFor(t.db, 'executor.demo').user).code;
    run(t.db, 'UPDATE telegram_link_codes SET expires_at = ? WHERE code = ?', ['2000-01-01T00:00:00.000Z', code]);
    await t.msg('c-1', `/start ${code}`);
    expect(t.transport.last()?.text).toBe(TEXT.linkFailed);
    expect(get(t.db, 'SELECT 1 AS ok FROM telegram_links WHERE chat_id = ?', ['c-1'])).toBeUndefined();
  });

  it('a chat linked to another user gets a fix-it hint that reveals nothing about that account', async () => {
    const t = setup();
    await t.link('supervisor.x', 'c-shared');
    const code = createLinkCode(t.db, ctxFor(t.db, 'executor.demo').user).code;
    await t.msg('c-shared', `/start ${code}`);
    expect(t.transport.last()?.text).toBe(CHAT_TAKEN);
    expect(get<{ user_id: number }>(t.db, 'SELECT user_id FROM telegram_links WHERE chat_id = ?', ['c-shared'])!.user_id).toBe(t.userId('supervisor.x'));
    // The rejected code was not consumed.
    expect(get<{ used_at: string | null }>(t.db, 'SELECT used_at FROM telegram_link_codes WHERE code = ?', [code])!.used_at).toBeNull();
  });

  it('linking is audited with channel telegram', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    const a = get<{ channel: string; action: string; user_id: number }>(
      t.db,
      `SELECT channel, action, user_id FROM audit_log WHERE record_type = 'telegram_link' AND record_id = ? ORDER BY id DESC LIMIT 1`,
      [t.userId('executor.demo')],
    );
    expect(a).toEqual({ channel: 'telegram', action: 'link', user_id: t.userId('executor.demo') });
  });

  it('a callback without a message is answered and ignored', async () => {
    const t = setup();
    await handleUpdate(t.deps, { callback_query: { id: 'cb-nomsg', data: `tx:${txIdForSite(t.db, 'X')}` } });
    expect(t.transport.callbacks.at(-1)).toMatchObject({ callbackId: 'cb-nomsg', text: TEXT.notAllowed });
    expect(t.transport.sent).toHaveLength(0);
  });
});

describe('notification recipients', () => {
  it('a reply notifies both the creator and the current owner, never the actor', async () => {
    const t = setup();
    await t.link('supervisor.all', 'c-all');
    await t.link('executor.demo', 'c-exec');
    await t.link('supervisor.x', 'c-x');
    const creator = t.userId('supervisor.all');
    const owner = t.userId('executor.demo');
    const actor = t.userId('supervisor.x');
    const task = createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: 'متابعة أعمال العزل', type: 'task', site_id: 'X', owner_id: owner, due_date: '2026-12-04' });
    run(t.db, 'DELETE FROM telegram_outbox');

    await t.press('c-x', `ta:${task.id}:reply`, 5);
    await t.msg('c-x', 'تمت المتابعة الميدانية');
    expect(t.outbox(creator).map((o) => o.kind)).toEqual(['reply']);
    expect(t.outbox(owner).map((o) => o.kind)).toEqual(['reply']);
    expect(t.outbox(actor)).toHaveLength(0);
    const audit = get<{ channel: string }>(t.db, `SELECT channel FROM audit_log WHERE record_type = 'transaction' AND record_id = ? AND action = 'reply' ORDER BY id DESC LIMIT 1`, [task.id]);
    expect(audit?.channel).toBe('telegram');

    await deliverOutbox(t.deps, 0);
    expect(t.transport.sent.some((s) => s.chatId === 'c-exec' && s.text.startsWith(`💬 تحديث على معاملة تتابعها: ${task.ref}`))).toBe(true);
    expect(t.transport.sent.some((s) => s.chatId === 'c-x' && s.text.startsWith('💬'))).toBe(false);
  });

  it('creating an observation for another follow-up user notifies them', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    await t.link('supervisor.all', 'c-sup');
    const execId = t.userId('executor.demo');
    const base = { type: OBS_TYPES[0], site_id: 'X', severity: OBS_SEVERITIES[0], description: 'تسرب مياه في دورات المياه', responsible_party: 'الطرف الثاني', due_date: '2026-12-03' };
    const obs = createObservation(ctxFor(t.db, 'supervisor.all'), { ...base, follow_up_user_id: execId });
    expect(t.outbox(execId).filter((o) => o.record_type === 'observation' && o.record_id === obs.id)).toHaveLength(1);
    const own = createObservation(ctxFor(t.db, 'supervisor.all'), base); // follow-up defaults to the actor
    expect(t.outbox(t.userId('supervisor.all')).filter((o) => o.record_type === 'observation' && o.record_id === own.id)).toHaveLength(0);
  });

  it('the owner picker only offers users who can open the task', async () => {
    const t = setup();
    await t.link('supervisor.all', 'c-sup');
    const execId = t.userId('executor.demo');
    run(t.db, `UPDATE users SET scope_record_types = '["observation"]' WHERE id = ?`, [execId]);
    await t.msg('c-sup', '/new');
    await t.msg('c-sup', 'مهمة لاختبار النطاق');
    await t.press('c-sup', 'nw:site:X', 2);
    const buttons = buttonsOf(t.transport.last()?.markup);
    expect(buttons).toContain(`nw:own:${t.userId('supervisor.x')}`);
    expect(buttons).not.toContain(`nw:own:${execId}`);
    await t.press('c-sup', `nw:own:${execId}`, 2);
    expect(t.transport.callbacks.at(-1)?.text).toBe('المستخدم المختار غير متاح لهذا الموقع.');
  });

  it('/new with «تخطٍّ» uses the default next step', async () => {
    const t = setup();
    await t.link('supervisor.all', 'c-sup');
    await t.msg('c-sup', '/new');
    await t.msg('c-sup', 'فحص مخارج الطوارئ');
    await t.press('c-sup', 'nw:site:Y', 2);
    await t.press('c-sup', `nw:own:${t.userId('executor.demo')}`, 2);
    await t.press('c-sup', 'nw:due:7', 2);
    await t.press('c-sup', 'nw:pri:urgent', 2);
    await t.press('c-sup', 'nw:skip', 2);
    expect(t.transport.last()?.text).toContain(TEXT.defaultNextStep);
    await t.press('c-sup', 'nw:ok', 3);
    const task = get<{ next_step: string; site_id: string; priority: string; due_date: string }>(t.db, `SELECT * FROM transactions WHERE subject = 'فحص مخارج الطوارئ'`)!;
    expect(task).toMatchObject({ next_step: TEXT.defaultNextStep, site_id: 'Y', priority: 'urgent', due_date: addDays('2026-11-29', 7) });
  });
});

describe('digest and minimal mode (review fixes)', () => {
  it('the digest only lists records still inside the recipient scope', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    const execId = t.userId('executor.demo');
    const sup = ctxFor(t.db, 'supervisor.all');
    const x = createTransaction(sup, { subject: 'مهمة X للملخص', type: 'task', site_id: 'X', owner_id: execId, due_date: '2026-11-30' });
    const y = createTransaction(sup, { subject: 'مهمة Y للملخص', type: 'task', site_id: 'Y', owner_id: execId, due_date: '2026-11-30' });
    run(t.db, `UPDATE users SET scope_sites = '["X"]' WHERE id = ?`, [execId]);
    t.deps.now = () => new Date('2026-11-29T06:00:00.000Z');
    expect(await runDailyDigest(t.deps)).toBe(true);
    const digest = t.transport.sent.find((s) => s.chatId === 'c-exec' && s.text.startsWith('☀️'));
    expect(digest?.text).toContain(x.ref);
    expect(digest?.text).not.toContain(y.ref);
    expect(JSON.stringify(digest?.markup)).not.toContain(`"tx:${y.id}"`);
  });

  it('the digest does not run twice even if the scheduler ticks again within the same Riyadh day', async () => {
    const t = setup();
    await t.link('executor.demo', 'c-exec');
    createTransaction(ctxFor(t.db, 'supervisor.all'), { subject: 'مهمة للملخص', type: 'task', site_id: 'X', owner_id: t.userId('executor.demo'), due_date: '2026-11-29' });
    t.deps.now = () => new Date('2026-11-29T05:00:00.000Z'); // exactly 08:00 Riyadh
    expect(await runDailyDigest(t.deps)).toBe(true);
    t.deps.now = () => new Date('2026-11-29T20:59:00.000Z'); // 23:59 Riyadh, same day
    expect(await runDailyDigest(t.deps)).toBe(false);
    expect(t.transport.sent.filter((s) => s.text.startsWith('☀️'))).toHaveLength(1);
  });

  it('minimal notifications carry only the ref, due date and link — no free text', async () => {
    const t = setup({ detail: 'minimal' });
    await t.link('executor.demo', 'c-exec');
    const secrets = ['موضوع-سري-1', 'جهة-سرية-2', 'خطوة-سرية-3'];
    const task = createTransaction(ctxFor(t.db, 'supervisor.all'), {
      subject: secrets[0]!,
      type: 'task',
      site_id: 'X',
      owner_id: t.userId('executor.demo'),
      due_date: '2026-12-01',
      next_party_name: secrets[1]!,
      next_step: secrets[2]!,
    });
    await deliverOutbox(t.deps, 0);
    const notice = t.transport.sent.find((s) => s.chatId === 'c-exec' && s.text.includes(task.ref));
    expect(notice?.text).toContain('📌 لديك مهمة جديدة');
    expect(notice?.text).toContain('01/12/2026');
    await t.press('c-exec', `tx:${task.id}`, notice!.messageId); // the on-demand card is minimal too
    const everything = JSON.stringify(t.transport.sent);
    for (const s of secrets) expect(everything).not.toContain(s);
  });

  it('day counts use correct Arabic number agreement', () => {
    expect([1, 2, 3, 10, 11].map(daysText)).toEqual(['يوم واحد', 'يومان', '3 أيام', '10 أيام', '11 يوماً']);
    expect(dueLine({ due_date: '2026-11-27', is_overdue: 1, overdue_days: 2, days_left: null })).toBe('🔴 متأخر يومان — الموعد 27/11/2026');
  });
});
