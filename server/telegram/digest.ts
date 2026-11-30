import { loadAuthUser } from '../auth/session';
import { all, get, run } from '../db/connection';
import { addDays } from '../lib/dates';
import { makeCtx, makeListQuery, type Ctx } from '../repositories/common';
import { listObservations } from '../repositories/observations';
import { listTransactions } from '../repositories/transactions';
import { formatDate } from './format';
import { cb, inline } from './keyboards';
import type { TelegramDeps } from './transport';

/** Daily digest at 08:00 Asia/Riyadh: my overdue and due-within-2-days open tasks and observations. */

const DIGEST_HOUR = '08:00';
const MAX_ITEMS = 10;

export function riyadhDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function riyadhTime(now: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
}

interface Item {
  kind: 'tx' | 'ob';
  id: number;
  ref: string;
  label: string;
  due_date: string;
}

/** Returns true when today's digest run happened (even if nobody had items), false if skipped. */
export async function runDailyDigest(deps: TelegramDeps): Promise<boolean> {
  const now = deps.now();
  const today = riyadhDate(now);
  if (riyadhTime(now) < DIGEST_HOUR) return false;
  const last = get<{ value: string }>(deps.db, `SELECT value FROM telegram_state WHERE key = 'digest_last_run'`);
  if (last && last.value >= today) return false;
  // Claim the day before sending so overlapping ticks or a restart never send twice.
  run(deps.db, `INSERT INTO telegram_state (key, value) VALUES ('digest_last_run', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [today]);

  const recipients = all<{ user_id: number; chat_id: string }>(
    deps.db,
    `SELECT l.user_id, l.chat_id FROM telegram_links l JOIN users u ON u.id = l.user_id AND u.active = 1
     LEFT JOIN telegram_prefs p ON p.user_id = l.user_id WHERE COALESCE(p.notify_digest, 1) = 1`,
  );
  const horizon = addDays(today, 2);
  for (const r of recipients) {
    const user = loadAuthUser(deps.db, r.user_id);
    if (!user) continue;
    // Same scoped repository queries as the web, evaluated on the Riyadh calendar day.
    const ctx: Ctx = { ...makeCtx(deps.db, { ...user, channel: 'telegram' }), today };
    const query = makeListQuery(today, { owner: String(user.id), kpi: 'open', pageSize: 500 });
    const due = (d: string | null): d is string => !!d && d <= horizon;
    const txs = ctx.scope.canType('transaction') ? listTransactions(ctx, query).rows.filter((t) => due(t.due_date)) : [];
    const obs = ctx.scope.canType('observation') ? listObservations(ctx, query).rows.filter((o) => due(o.due_date)) : [];
    const items: Item[] = [
      ...txs.map((t) => ({ kind: 'tx' as const, id: t.id, ref: t.ref, label: deps.detail === 'minimal' ? 'مهمة' : t.subject, due_date: t.due_date! })),
      ...obs.map((o) => ({ kind: 'ob' as const, id: o.id, ref: o.ref, label: 'ملاحظة', due_date: o.due_date! })),
    ].sort((a, b) => a.due_date.localeCompare(b.due_date) || a.ref.localeCompare(b.ref));
    if (!items.length) continue; // no noise on quiet days

    const overdue = items.filter((i) => i.due_date < today).length;
    const soon = items.length - overdue;
    const shown = items.slice(0, MAX_ITEMS);
    const lines = [
      `☀️ ملخصك اليومي — ${formatDate(today)}`,
      `🔴 متأخرة: ${overdue} | 🟠 تستحق خلال يومين: ${soon}`,
      '',
      ...shown.map((i) => `${i.due_date < today ? '🔴' : '🟠'} ${i.ref} — ${i.label.length > 50 ? `${i.label.slice(0, 50)}…` : i.label} (${formatDate(i.due_date)})`),
      ...(items.length > MAX_ITEMS ? [`… و${items.length - MAX_ITEMS} أخرى في المنصة`] : []),
    ];
    const markup = inline(shown.map((i) => [cb(i.ref, `${i.kind}:${i.id}`)]));
    try {
      await deps.transport.send(r.chat_id, lines.join('\n'), markup);
    } catch {
      // A single failing chat must not stop the digest for others.
    }
  }
  return true;
}

export function startDigestScheduler(deps: TelegramDeps, intervalMs = 60_000): () => void {
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    runDailyDigest(deps)
      .catch(() => undefined)
      .finally(() => {
        busy = false;
      });
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  return () => clearInterval(timer);
}
