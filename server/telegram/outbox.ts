import { loadAuthUser } from '../auth/session';
import { all, get, run, type DB } from '../db/connection';
import { makeCtx, type Ctx } from '../repositories/common';
import { getDeliverable } from '../repositories/deliverables';
import type { TransactionRow } from '../repositories/transactions';
import { dueLine, formatDate, linkTail, recordUrl } from './format';
import { linkOnlyKeyboard } from './keyboards';
import { obsMessage } from './handlers/observations';
import { txMessage } from './handlers/taskActions';
import type { Markup, TelegramDeps } from './transport';

/**
 * Notification outbox. Rows are inserted by the repositories inside the same DB transaction as the
 * business change (so a rolled-back change never notifies), and delivered asynchronously by the worker.
 * The message is rendered at delivery time for the recipient, with only the actions they are allowed.
 */

type PrefColumn = 'notify_assign' | 'notify_replies' | 'notify_reviews';
/** assign: new owner · reply: reply/close → creator, previous owner · observation: new follow-up user ·
 *  review: deliverable received → reviewer · approval: deliverable awaiting approval → approver. */
export type OutboxKind = 'assign' | 'reply' | 'observation' | 'review' | 'approval';
const PREF_BY_KIND: Record<OutboxKind, PrefColumn> = {
  assign: 'notify_assign',
  observation: 'notify_assign',
  reply: 'notify_replies',
  review: 'notify_reviews',
  approval: 'notify_reviews',
};
const MAX_ATTEMPTS = 8;

function wants(db: DB, userId: number, pref: PrefColumn): boolean {
  const row = get<{ pref: number }>(
    db,
    `SELECT COALESCE(p.${pref}, 1) AS pref FROM telegram_links l JOIN users u ON u.id = l.user_id AND u.active = 1
     LEFT JOIN telegram_prefs p ON p.user_id = l.user_id WHERE l.user_id = ?`,
    [userId],
  );
  return !!row?.pref;
}

function enqueue(ctx: Ctx, userId: number | null | undefined, kind: OutboxKind, recordType: string, recordId: number, ref: string): void {
  if (userId == null || userId === ctx.user.id) return; // never notify the actor about their own action
  if (!wants(ctx.db, userId, PREF_BY_KIND[kind])) return;
  // Only the reference is stored: the text is rendered at delivery time according to TELEGRAM_DETAIL.
  run(ctx.db, 'INSERT INTO telegram_outbox (user_id, kind, record_type, record_id, payload_json, created_at) VALUES (?,?,?,?,?,?)', [
    userId,
    kind,
    recordType,
    recordId,
    JSON.stringify({ ref }),
    new Date().toISOString(),
  ]);
}

/** Call inside the business transaction. The actor is always `ctx.user` and is never notified. */
export function enqueueTelegram(ctx: Ctx, userId: number | null, kind: 'assign' | 'reply', row: TransactionRow): void {
  enqueue(ctx, userId, kind, 'transaction', row.id, row.ref);
}

/** Deliverable notices are link-only: review/approval decisions are never possible through Telegram. */
export function enqueueDeliverableNotice(ctx: Ctx, userId: number | null, kind: 'review' | 'approval', recordId: number, ref: string): void {
  enqueue(ctx, userId, kind, 'deliverable', recordId, ref);
}

export function enqueueObservationAssignment(ctx: Ctx, userId: number | null, recordId: number, ref: string): void {
  enqueue(ctx, userId, 'observation', 'observation', recordId, ref);
}

export interface OutboxRow {
  id: number;
  user_id: number;
  kind: string;
  record_type: string;
  record_id: number;
  payload_json: string;
  chat_id: string;
  attempts: number;
}

/** TELEGRAM_DETAIL=minimal: only the reference, the due date and the platform link — no free text. */
function minimalBody(deps: TelegramDeps, r: { id: number; ref: string } & Parameters<typeof dueLine>[0], path: 'transactions' | 'observations'): string {
  return [r.ref, dueLine(r), ...linkTail(recordUrl(deps, path, r.id))].join('\n');
}

function recipientCtx(db: DB, userId: number): Ctx | null {
  const u = loadAuthUser(db, userId);
  return u ? makeCtx(db, { ...u, channel: 'telegram' }) : null;
}

/** Builds the message for one outbox row. Returns null when the record is no longer visible to the recipient. */
export function renderOutbox(deps: TelegramDeps, row: Pick<OutboxRow, 'user_id' | 'kind' | 'record_type' | 'record_id'>): { text: string; markup?: Markup } | null {
  const ctx = recipientCtx(deps.db, row.user_id);
  if (!ctx) return null;
  try {
    if (row.record_type === 'transaction') {
      const m = txMessage(deps, ctx, row.record_id);
      const header =
        row.kind === 'assign'
          ? '📌 لديك مهمة جديدة مسندة إليك'
          : m.row.status === 'completed'
            ? `✅ أُغلقت معاملة تتابعها: ${m.row.ref}`
            : `💬 تحديث على معاملة تتابعها: ${m.row.ref}`;
      return { text: `${header}\n\n${deps.detail === 'minimal' ? minimalBody(deps, m.row, 'transactions') : m.text}`, markup: m.markup };
    }
    if (row.record_type === 'observation') {
      const m = obsMessage(deps, ctx, row.record_id);
      return { text: `📍 لديك ملاحظة مسندة إليك\n\n${deps.detail === 'minimal' ? minimalBody(deps, m.row, 'observations') : m.text}`, markup: m.markup };
    }
    if (row.record_type === 'deliverable') {
      const d = getDeliverable(ctx, row.record_id);
      // Rows queued before the review/approval split used kind 'review' for both recipients.
      const approval = row.kind === 'approval' || (d.approver_id === ctx.user.id && d.reviewer_id !== ctx.user.id);
      const header = approval ? '📄 مخرج بانتظار اعتمادك' : '📄 مخرج مستلم بانتظار مراجعتك';
      const url = recordUrl(deps, 'deliverables', d.id);
      const text = [
        header,
        '',
        deps.detail === 'minimal' ? d.ref : `${d.ref} — ${d.name}`,
        `موعد الاعتماد: ${formatDate(d.approval_due)}`,
        'المراجعة والاعتماد من المنصة فقط.',
        ...linkTail(url),
      ].join('\n');
      return { text, markup: linkOnlyKeyboard(url) };
    }
  } catch {
    return null; // out of scope now, or deleted
  }
  return null;
}

export async function deliverOutbox(deps: TelegramDeps, pauseMs = 60): Promise<number> {
  const now = deps.now().toISOString();
  const rows = all<OutboxRow>(
    deps.db,
    `SELECT o.id, o.user_id, o.kind, o.record_type, o.record_id, o.payload_json, l.chat_id, o.attempts
     FROM telegram_outbox o JOIN telegram_links l ON l.user_id = o.user_id JOIN users u ON u.id = o.user_id AND u.active = 1
     WHERE o.sent_at IS NULL AND COALESCE(o.next_attempt_at, '') <= ? AND o.attempts < ? ORDER BY o.id LIMIT 20`,
    [now, MAX_ATTEMPTS],
  );
  let sent = 0;
  for (const row of rows) {
    const message = renderOutbox(deps, row);
    if (!message) {
      run(deps.db, `UPDATE telegram_outbox SET attempts = ?, last_error = 'record not visible to recipient' WHERE id = ?`, [MAX_ATTEMPTS, row.id]);
      continue;
    }
    try {
      await deps.transport.send(row.chat_id, message.text, message.markup);
      run(deps.db, 'UPDATE telegram_outbox SET sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?', [deps.now().toISOString(), row.id]);
      sent++;
    } catch (e) {
      const err = e as { message?: string; error_code?: number; parameters?: { retry_after?: number } };
      const attempts = err.error_code === 403 ? MAX_ATTEMPTS : row.attempts + 1; // 403 = the user blocked the bot
      const delay = err.error_code === 429 && err.parameters?.retry_after ? err.parameters.retry_after : Math.min(3600, 2 ** attempts * 5);
      run(deps.db, 'UPDATE telegram_outbox SET attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?', [
        attempts,
        String(err.message ?? 'delivery failed').slice(0, 300),
        new Date(deps.now().getTime() + delay * 1000).toISOString(),
        row.id,
      ]);
    }
    if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
  }
  return sent;
}

export function startOutboxWorker(deps: TelegramDeps, intervalMs = 4000): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    deliverOutbox(deps)
      .catch(() => undefined)
      .finally(() => {
        busy = false;
      });
  }, intervalMs);
  return () => clearInterval(timer);
}
