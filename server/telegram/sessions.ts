import { get, run } from '../db/connection';
import type { TelegramDeps } from './transport';

/** Multi-step conversation state, persisted so a server restart doesn't corrupt a flow. */
export type Flow = 'new' | 'tx_reply' | 'tx_close' | 'obs_reply';

const TTL_MS = 30 * 60 * 1000;

export interface Session<T = Record<string, unknown>> {
  flow: Flow;
  data: T;
}

export function getSession<T = Record<string, unknown>>(deps: TelegramDeps, chatId: string, userId: number): Session<T> | null {
  const row = get<{ flow: Flow; data_json: string; expires_at: string; user_id: number }>(
    deps.db,
    'SELECT flow, data_json, expires_at, user_id FROM telegram_sessions WHERE chat_id = ?',
    [chatId],
  );
  if (!row) return null;
  if (row.user_id !== userId || row.expires_at < deps.now().toISOString()) {
    clearSession(deps, chatId);
    return null;
  }
  try {
    return { flow: row.flow, data: JSON.parse(row.data_json) as T };
  } catch {
    clearSession(deps, chatId);
    return null;
  }
}

export function setSession(deps: TelegramDeps, chatId: string, userId: number, flow: Flow, data: object): void {
  const expires = new Date(deps.now().getTime() + TTL_MS).toISOString();
  run(
    deps.db,
    `INSERT INTO telegram_sessions (chat_id, user_id, flow, data_json, expires_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET user_id = excluded.user_id, flow = excluded.flow, data_json = excluded.data_json, expires_at = excluded.expires_at`,
    [chatId, userId, flow, JSON.stringify(data), expires],
  );
}

export function clearSession(deps: TelegramDeps, chatId: string): void {
  run(deps.db, 'DELETE FROM telegram_sessions WHERE chat_id = ?', [chatId]);
}
