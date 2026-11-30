import { randomBytes } from 'node:crypto';
import { loadAuthUser, type AuthUser } from '../auth/session';
import { writeAudit } from '../audit/audit';
import { get, run, tx, type DB } from '../db/connection';
import { nowIso } from '../lib/dates';
import { badRequest, forbidden } from '../lib/http';
import { makeCtx, type Ctx } from '../repositories/common';

/** Linking service: one-time codes, chat ↔ user binding, notification preferences. */

const CODE_TTL_MS = 10 * 60_000;
export const PREF_KEYS = ['notify_assign', 'notify_digest', 'notify_reviews', 'notify_replies'] as const;
export type PrefKey = (typeof PREF_KEYS)[number];
export type TelegramPrefs = Record<PrefKey, number>;
const DEFAULT_PREFS: TelegramPrefs = { notify_assign: 1, notify_digest: 1, notify_reviews: 1, notify_replies: 1 };

/** Shown verbatim by the bot: it reveals nothing about the other account and tells the user how to fix it. */
export const CHAT_TAKEN = 'هذه المحادثة مربوطة بحساب آخر في المنصة. أرسل /unlink أولاً ثم أعد المحاولة.';

/** Issues a random single-use code (expires in 10 minutes). Any older pending code of the user stops working. */
export function createLinkCode(db: DB, user: AuthUser): { code: string; expires_at: string } {
  const code = randomBytes(9).toString('base64url'); // 12 URL-safe chars, valid in a t.me start parameter
  const now = nowIso();
  const expires = new Date(Date.parse(now) + CODE_TTL_MS).toISOString();
  tx(db, () => {
    run(db, 'UPDATE telegram_link_codes SET expires_at = ? WHERE user_id = ? AND used_at IS NULL AND expires_at > ?', [now, user.id, now]);
    run(db, 'INSERT INTO telegram_link_codes (code, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [code, user.id, now, expires]);
  });
  return { code, expires_at: expires };
}

export function linkStatus(db: DB, userId: number) {
  const link = get<{ tg_username: string | null; tg_first_name: string | null; linked_at: string }>(
    db,
    'SELECT tg_username, tg_first_name, linked_at FROM telegram_links WHERE user_id = ?',
    [userId],
  );
  const pending = get<{ expires_at: string }>(
    db,
    'SELECT expires_at FROM telegram_link_codes WHERE user_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1',
    [userId, nowIso()],
  );
  const botName = get<{ value: string }>(db, `SELECT value FROM telegram_state WHERE key = 'bot_username'`)?.value || process.env.TELEGRAM_BOT_USERNAME || null;
  return {
    configured: !!process.env.TELEGRAM_BOT_TOKEN?.trim(),
    bot_username: botName,
    linked: link ?? null,
    prefs: getPrefs(db, userId),
    pending_until: pending?.expires_at ?? null,
  };
}

export function getPrefs(db: DB, userId: number): TelegramPrefs {
  const row = get<TelegramPrefs>(db, `SELECT ${PREF_KEYS.join(', ')} FROM telegram_prefs WHERE user_id = ?`, [userId]);
  return row ? { ...row } : { ...DEFAULT_PREFS };
}

/** Partial update of the user's own notification preferences (audited). Unknown keys are ignored. */
export function setTelegramPrefs(db: DB, user: AuthUser, values: Record<string, unknown>): TelegramPrefs {
  const before = getPrefs(db, user.id);
  const next = { ...before };
  for (const k of PREF_KEYS) if (values[k] !== undefined) next[k] = values[k] ? 1 : 0;
  const changed = PREF_KEYS.filter((k) => next[k] !== before[k]);
  tx(db, () => {
    run(
      db,
      `INSERT INTO telegram_prefs (user_id, ${PREF_KEYS.join(', ')}) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET ${PREF_KEYS.map((k) => `${k} = excluded.${k}`).join(', ')}`,
      [user.id, ...PREF_KEYS.map((k) => next[k])],
    );
    if (changed.length) {
      writeAudit(db, user, {
        recordType: 'telegram_prefs',
        recordId: user.id,
        action: 'update',
        before: Object.fromEntries(changed.map((k) => [k, !!before[k]])),
        after: Object.fromEntries(changed.map((k) => [k, !!next[k]])),
      });
    }
  });
  return next;
}

export function unlinkTelegram(db: DB, userId: number, actor: AuthUser | null = null, channel: 'web' | 'telegram' = 'web'): void {
  const link = get<{ chat_id: string }>(db, 'SELECT chat_id FROM telegram_links WHERE user_id = ?', [userId]);
  if (!link) return;
  tx(db, () => {
    run(db, 'DELETE FROM telegram_links WHERE user_id = ?', [userId]);
    run(db, 'DELETE FROM telegram_sessions WHERE chat_id = ?', [link.chat_id]);
    writeAudit(db, actor, { recordType: 'telegram_link', recordId: userId, action: 'unlink', before: { linked: true }, after: { linked: false }, channel });
  });
}

/**
 * Validates a one-time code and binds the chat to its user. The code is claimed with a conditional
 * UPDATE inside the same transaction, so it can never be used twice.
 */
export function consumeLinkCode(db: DB, code: string, chatId: string, username?: string, firstName?: string): AuthUser {
  return tx(db, () => {
    const now = nowIso();
    const row = get<{ user_id: number }>(db, 'SELECT user_id FROM telegram_link_codes WHERE code = ? AND used_at IS NULL AND expires_at > ?', [code, now]);
    if (!row) throw badRequest('رمز الربط غير صالح أو منتهي');
    const user = loadAuthUser(db, row.user_id); // inactive users are rejected
    if (!user) throw forbidden();
    const other = get<{ user_id: number }>(db, 'SELECT user_id FROM telegram_links WHERE chat_id = ?', [chatId]);
    if (other && other.user_id !== user.id) throw badRequest(CHAT_TAKEN);
    const claimed = run(db, 'UPDATE telegram_link_codes SET used_at = ? WHERE code = ? AND used_at IS NULL', [now, code]);
    if (claimed.changes !== 1) throw badRequest('رمز الربط غير صالح أو منتهي');

    const previous = get<{ chat_id: string }>(db, 'SELECT chat_id FROM telegram_links WHERE user_id = ?', [user.id]);
    if (previous) run(db, 'DELETE FROM telegram_sessions WHERE chat_id = ?', [previous.chat_id]);
    run(db, 'DELETE FROM telegram_links WHERE user_id = ?', [user.id]);
    run(db, 'INSERT INTO telegram_links (user_id, chat_id, tg_username, tg_first_name, linked_at) VALUES (?, ?, ?, ?, ?)', [
      user.id,
      chatId,
      username ?? null,
      firstName ?? null,
      now,
    ]);
    run(db, 'INSERT OR IGNORE INTO telegram_prefs (user_id) VALUES (?)', [user.id]);
    const linked: AuthUser = { ...user, channel: 'telegram' };
    writeAudit(db, linked, {
      recordType: 'telegram_link',
      recordId: user.id,
      action: previous ? 'relink' : 'link',
      before: { linked: !!previous },
      after: { linked: true, tg_username: username ?? null },
    });
    return linked;
  });
}

/** The platform user bound to a private chat, or null (unlinked chat or inactive user). */
export function userForChat(db: DB, chatId: string): AuthUser | null {
  const row = get<{ user_id: number }>(db, 'SELECT l.user_id FROM telegram_links l JOIN users u ON u.id = l.user_id WHERE l.chat_id = ? AND u.active = 1', [chatId]);
  if (!row) return null;
  const user = loadAuthUser(db, row.user_id);
  return user ? { ...user, channel: 'telegram' } : null;
}

/** Builds the same Ctx the web uses (scopes + permissions), with the audit channel set to telegram. */
export function telegramCtx(db: DB, chatId: string): Ctx | null {
  const user = userForChat(db, chatId);
  return user ? makeCtx(db, user) : null;
}
