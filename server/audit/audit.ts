import type { AuthUser } from '../auth/session';
import { run, type DB } from '../db/connection';
import { nowIso } from '../lib/dates';
import { AUDIT_COLUMNS, chainPayload, ensureChainFunction, GENESIS, type AuditValues } from './chain';
import { securityEventFromAudit } from '../security/events';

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

/** Append-only audit writer. The table rejects UPDATE/DELETE via triggers, and every row is chained (M5). */
export function writeAudit(db: DB, actor: AuthUser | null, e: AuditEntry): void {
  const sites = (e.sites ?? []).filter((s): s is string => !!s);
  const values: AuditValues = [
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
  ];
  ensureChainFunction(db);
  // One statement reads the previous hash and inserts the new row, so it is atomic even when another
  // process (e.g. the backup command) writes to the log at the same time.
  run(
    db,
    `INSERT INTO audit_log (${AUDIT_COLUMNS.join(', ')}, prev_hash, hash)
     SELECT ${AUDIT_COLUMNS.map(() => '?').join(',')}, p.h, mutaba_audit_chain(p.h, ?)
     FROM (SELECT COALESCE((SELECT hash FROM audit_log WHERE hash IS NOT NULL ORDER BY id DESC LIMIT 1), '${GENESIS}') AS h) p`,
    [...values, chainPayload(values)],
  );
  securityEventFromAudit(actor, e);
}
