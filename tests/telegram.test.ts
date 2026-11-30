import { describe, expect, it } from 'vitest';
import { all, get, run, scalar } from '../server/db/connection';
import { createTransaction } from '../server/repositories/transactions';
import { consumeLinkCode, createLinkCode, linkStatus, setTelegramPrefs, unlinkTelegram, userForChat } from '../server/telegram/service';
import { ctxFor, seededDb, startServer } from './helpers';

/** Service-level tests for linking and the audit channel (bot flows are in telegram-bot.test.ts). */

const db = seededDb();
const userId = (username: string) => get<{ id: number }>(db, 'SELECT id FROM users WHERE username = ?', [username])!.id;

describe('Telegram linking service', () => {
  it('links a valid code once and rejects reuse', () => {
    const code = createLinkCode(db, ctxFor(db, 'supervisor.x').user);
    expect(code.code.length).toBeGreaterThanOrEqual(8);
    expect(consumeLinkCode(db, code.code, 'chat-100', 'sample', 'سارة').id).toBe(userId('supervisor.x'));
    expect(userForChat(db, 'chat-100')?.channel).toBe('telegram');
    expect(() => consumeLinkCode(db, code.code, 'chat-100')).toThrow();
  });

  it('rejects expired codes', () => {
    const expired = createLinkCode(db, ctxFor(db, 'supervisor.all').user);
    run(db, 'UPDATE telegram_link_codes SET expires_at = ? WHERE code = ?', ['2000-01-01T00:00:00.000Z', expired.code]);
    expect(() => consumeLinkCode(db, expired.code, 'chat-expired')).toThrow();
  });

  it('rejects inactive users, and an inactive linked user loses access', () => {
    const leader = userId('leader.demo');
    const code = createLinkCode(db, ctxFor(db, 'leader.demo').user);
    consumeLinkCode(db, code.code, 'chat-leader');
    run(db, 'UPDATE users SET active = 0 WHERE id = ?', [leader]);
    expect(userForChat(db, 'chat-leader')).toBeNull();
    const again = createLinkCode(db, { ...ctxFor(db, 'admin.demo').user, id: leader });
    expect(() => consumeLinkCode(db, again.code, 'chat-leader-2')).toThrow();
    run(db, 'UPDATE users SET active = 1 WHERE id = ?', [leader]);
  });

  it('a chat linked to one user cannot be linked to another; relinking a user replaces the chat', () => {
    const exec = createLinkCode(db, ctxFor(db, 'executor.demo').user);
    expect(() => consumeLinkCode(db, exec.code, 'chat-100')).toThrow(); // chat-100 belongs to supervisor.x
    const again = createLinkCode(db, ctxFor(db, 'supervisor.x').user);
    consumeLinkCode(db, again.code, 'chat-101');
    expect(userForChat(db, 'chat-100')).toBeNull();
    expect(userForChat(db, 'chat-101')?.id).toBe(userId('supervisor.x'));
  });

  it('status never exposes the token', () => {
    const prev = process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN = '123456:SECRET-TOKEN-VALUE';
    const status = linkStatus(db, userId('supervisor.x'));
    expect(status.configured).toBe(true);
    expect(JSON.stringify(status)).not.toContain('SECRET-TOKEN-VALUE');
    // Assigning undefined would store the string "undefined" and make later tests think a bot is configured.
    if (prev === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = prev;
  });

  it('a newer code invalidates the pending one, and linking is audited with channel telegram', () => {
    const approver = userId('approver.demo');
    const first = createLinkCode(db, ctxFor(db, 'approver.demo').user);
    const second = createLinkCode(db, ctxFor(db, 'approver.demo').user);
    expect(second.code).not.toBe(first.code);
    expect(() => consumeLinkCode(db, first.code, 'chat-appr')).toThrow();
    consumeLinkCode(db, second.code, 'chat-appr', 'appr_user');
    const a = get<{ channel: string; action: string; user_id: number }>(
      db,
      `SELECT channel, action, user_id FROM audit_log WHERE record_type = 'telegram_link' AND record_id = ? ORDER BY id DESC LIMIT 1`,
      [approver],
    );
    expect(a).toEqual({ channel: 'telegram', action: 'link', user_id: approver });
    expect(linkStatus(db, approver).pending_until).toBeNull();
  });

  it('notification preference changes are audited, unchanged saves are not', () => {
    const u = ctxFor(db, 'executor.demo').user;
    const count = () => scalar(db, `SELECT COUNT(*) FROM audit_log WHERE record_type = 'telegram_prefs' AND record_id = ?`, [u.id]);
    const before = count();
    expect(setTelegramPrefs(db, u, { notify_digest: false, unknown_key: true })).toMatchObject({ notify_digest: 0, notify_assign: 1 });
    expect(count()).toBe(before + 1);
    const row = get<{ before_json: string; after_json: string; channel: string }>(
      db,
      `SELECT before_json, after_json, channel FROM audit_log WHERE record_type = 'telegram_prefs' AND record_id = ? ORDER BY id DESC LIMIT 1`,
      [u.id],
    )!;
    expect(JSON.parse(row.before_json)).toEqual({ notify_digest: true });
    expect(JSON.parse(row.after_json)).toEqual({ notify_digest: false });
    expect(row.channel).toBe('web');
    setTelegramPrefs(db, u, { notify_digest: false });
    expect(count()).toBe(before + 1);
  });

  it('the platform runs without a token and reports the bot as not configured', async () => {
    const prev = process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_BOT_TOKEN;
    const server = await startServer(seededDb());
    try {
      const cookie = await server.login('executor.demo');
      const res = await server.api(cookie, '/api/telegram/status');
      expect(res.status).toBe(200);
      const body = (await res.json()) as { configured: boolean; linked: unknown };
      expect(body).toMatchObject({ configured: false, linked: null });
      expect((await server.api(cookie, '/api/transactions')).status).toBe(200);
      expect((await server.api(cookie, '/api/telegram/admin-links')).status).toBe(403);
    } finally {
      await server.close();
      if (prev !== undefined) process.env.TELEGRAM_BOT_TOKEN = prev;
    }
  });

  it('web actions are audited with channel web, bot actions with channel telegram', () => {
    const web = createTransaction(ctxFor(db, 'supervisor.all'), { subject: 'من الويب', type: 'task', site_id: 'X', due_date: '2026-12-01' });
    const botCtx = ctxFor(db, 'supervisor.all');
    botCtx.user.channel = 'telegram';
    const viaBot = createTransaction(botCtx, { subject: 'من تليجرام', type: 'task', site_id: 'X', due_date: '2026-12-01' });
    const ch = (id: number) => get<{ channel: string }>(db, `SELECT channel FROM audit_log WHERE record_type = 'transaction' AND record_id = ? AND action = 'create'`, [id])!.channel;
    expect(ch(web.id)).toBe('web');
    expect(ch(viaBot.id)).toBe('telegram');
  });

  it('admin unlink is audited with channel web', () => {
    unlinkTelegram(db, userId('supervisor.x'), ctxFor(db, 'admin.demo').user, 'web');
    expect(userForChat(db, 'chat-101')).toBeNull();
    const rows = all<{ channel: string }>(db, `SELECT channel FROM audit_log WHERE record_type = 'telegram_link' AND action = 'unlink'`);
    expect(rows.at(-1)?.channel).toBe('web');
  });
});
