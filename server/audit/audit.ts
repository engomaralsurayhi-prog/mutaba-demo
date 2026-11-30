import type { AuthUser } from '../auth/session';
import { run, type DB } from '../db/connection';
import { nowIso } from '../lib/dates';

export interface AuditEntry {
  recordType: string;
  recordId: number | null;
  ref?: string | null;
  action: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  sites?: (string | null)[];
  source?: string | null;
  channel?: 'web' | 'telegram';
}

/** Keeps only the keys whose values changed between before and after. */
export function diff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } | null {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    const bv = before[k] ?? null;
    const av = after[k] ?? null;
    if (JSON.stringify(bv) !== JSON.stringify(av)) {
      b[k] = bv;
      a[k] = av;
    }
  }
  return Object.keys(a).length ? { before: b, after: a } : null;
}

/** Append-only audit writer. The table itself rejects UPDATE/DELETE via triggers. */
export function writeAudit(db: DB, actor: AuthUser | null, e: AuditEntry): void {
  const sites = (e.sites ?? []).filter((s): s is string => !!s);
  run(
    db,
    `INSERT INTO audit_log (at, user_id, user_name, role, record_type, record_id, record_ref, action, before_json, after_json, sites_json, source, channel)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      nowIso(),
      actor?.id ?? null,
      actor?.name ?? 'النظام',
      actor?.role ?? 'system',
      e.recordType,
      e.recordId,
      e.ref ?? null,
      e.action,
      e.before ? JSON.stringify(e.before) : null,
      e.after ? JSON.stringify(e.after) : null,
      JSON.stringify(sites),
      e.source ?? null,
      e.channel ?? actor?.channel ?? 'web',
    ],
  );
}
