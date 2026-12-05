import { createHmac } from 'node:crypto';
import { all, type DB } from '../db/connection';
import { dataKey } from '../security/secrets';

/**
 * Tamper-evident audit log (security review M5).
 *
 * Each row stores hash = HMAC-SHA256(MUTABA_AUDIT_KEY, prev_hash + row content). Changing, deleting or
 * inserting a row anywhere in the middle breaks every later link, and without the key nobody can recompute
 * the chain. Removing rows from the end is detected by comparing with the anchors (last id + hash) that the
 * server sends to the security event log every hour — keep that log outside this server (SIEM).
 */
export const AUDIT_COLUMNS = ['at', 'user_id', 'user_name', 'role', 'record_type', 'record_id', 'record_ref', 'action', 'before_json', 'after_json', 'sites_json', 'source', 'channel'] as const;
export type AuditValues = (string | number | null)[];
export const GENESIS = 'genesis';

export function chainPayload(values: AuditValues): string {
  return JSON.stringify(values);
}

function chainHash(prev: string, payload: string): string {
  return createHmac('sha256', dataKey('MUTABA_AUDIT_KEY')).update(prev).update('\n').update(payload).digest('hex');
}

const registered = new WeakSet<object>();
export function ensureChainFunction(db: DB): void {
  if (registered.has(db)) return;
  db.function('mutaba_audit_chain', { deterministic: true }, (prev, payload) => chainHash(String(prev), String(payload)));
  registered.add(db);
}

export interface ChainReport {
  ok: boolean;
  total: number;
  /** Rows written before the chain existed (older databases) — not covered. */
  unchained: number;
  checked: number;
  lastId: number | null;
  lastHash: string | null;
  /** First row where the chain breaks, and why. */
  brokenAt?: { id: number; reason: 'content_changed' | 'link_broken' | 'missing_hash' };
}

type Row = Record<(typeof AUDIT_COLUMNS)[number], string | number | null> & { id: number; prev_hash: string | null; hash: string | null };

export function verifyAuditChain(db: DB): ChainReport {
  const rows = all<Row>(db, `SELECT id, ${AUDIT_COLUMNS.join(', ')}, prev_hash, hash FROM audit_log ORDER BY id`);
  let unchained = 0;
  let checked = 0;
  let prev: string | null = null;
  for (const r of rows) {
    if (prev === null && r.hash === null) {
      unchained++;
      continue;
    }
    const expectedPrev = prev ?? GENESIS;
    const base = { ok: false, total: rows.length, unchained, checked, lastId: r.id, lastHash: prev };
    if (r.hash === null) return { ...base, brokenAt: { id: r.id, reason: 'missing_hash' } };
    if (r.prev_hash !== expectedPrev) return { ...base, brokenAt: { id: r.id, reason: 'link_broken' } };
    const values = AUDIT_COLUMNS.map((c) => r[c]);
    if (chainHash(expectedPrev, chainPayload(values)) !== r.hash) return { ...base, brokenAt: { id: r.id, reason: 'content_changed' } };
    prev = r.hash;
    checked++;
  }
  const last = rows.at(-1);
  return { ok: true, total: rows.length, unchained, checked, lastId: last?.id ?? null, lastHash: prev };
}

/** The newest link — what the anchors record. */
export function auditHead(db: DB): { id: number; hash: string } | null {
  return all<{ id: number; hash: string }>(db, 'SELECT id, hash FROM audit_log WHERE hash IS NOT NULL ORDER BY id DESC LIMIT 1')[0] ?? null;
}
