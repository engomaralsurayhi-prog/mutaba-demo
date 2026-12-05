import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { AuditEntry } from '../audit/audit';
import type { AuthUser } from '../auth/session';
import { DATA_DIR } from '../db/connection';

/**
 * Security event log for the organization's SIEM (security review M5).
 *
 * One JSON object per line, with field names from the Elastic Common Schema (ECS) so most SIEMs can read it
 * without a custom parser. Destination — MUTABA_SECURITY_LOG:
 *   (unset)  data/logs/security-events.jsonl
 *   stdout   standard output, for platforms that ship container output to the SIEM
 *   <path>   that file
 *   off      disabled
 * Events carry ids, roles, addresses and actions — never national IDs, file contents or record text.
 */
export type Outcome = 'success' | 'failure' | 'unknown';

export interface SecurityEvent {
  action: string;
  category: 'authentication' | 'session' | 'iam' | 'web' | 'file' | 'database' | 'configuration';
  outcome: Outcome;
  user?: { id: number | null; role?: string | null } | null;
  ip?: string | null;
  path?: string | null;
  detail?: Record<string, unknown> | null;
}

function destination(): string | null {
  const v = process.env.MUTABA_SECURITY_LOG?.trim();
  if (v === 'off' || (!v && process.env.VITEST)) return null;
  if (v === 'stdout') return 'stdout';
  return v ? resolve(v) : resolve(DATA_DIR, 'logs', 'security-events.jsonl');
}

export function toEcs(e: SecurityEvent, now = new Date()): Record<string, unknown> {
  return {
    '@timestamp': now.toISOString(),
    'ecs.version': '8.11.0',
    service: { name: 'mutaba' },
    event: { kind: 'event', category: [e.category], action: e.action, outcome: e.outcome },
    ...(e.user ? { user: { id: e.user.id === null ? null : String(e.user.id), roles: e.user.role ? [e.user.role] : [] } } : {}),
    ...(e.ip ? { source: { ip: e.ip } } : {}),
    ...(e.path ? { url: { path: e.path } } : {}),
    ...(e.detail ? { mutaba: e.detail } : {}),
  };
}

let warned = false;
export function securityEvent(e: SecurityEvent): void {
  const dest = destination();
  if (!dest) return;
  const line = JSON.stringify(toEcs(e)) + '\n';
  try {
    if (dest === 'stdout') process.stdout.write(line);
    else {
      mkdirSync(dirname(dest), { recursive: true });
      appendFileSync(dest, line, { mode: 0o600 });
    }
  } catch {
    // Never let logging break a request; say so once.
    if (!warned) console.error('تعذر الكتابة في سجل الأحداث الأمنية — تحقق من MUTABA_SECURITY_LOG');
    warned = true;
  }
}

const AUDIT_EVENTS: Record<string, { category: SecurityEvent['category']; outcome: Outcome }> = {
  login: { category: 'authentication', outcome: 'success' },
  logout: { category: 'session', outcome: 'success' },
  login_denied: { category: 'authentication', outcome: 'failure' },
  login_locked: { category: 'authentication', outcome: 'failure' },
  rate_limited: { category: 'web', outcome: 'failure' },
  csrf_blocked: { category: 'web', outcome: 'failure' },
  upload_blocked: { category: 'file', outcome: 'failure' },
  backup_created: { category: 'database', outcome: 'success' },
  backup_restored: { category: 'database', outcome: 'success' },
};

/** Mirrors security-relevant audit rows into the event log: sign-in, refusals, and user/permission changes. */
export function securityEventFromAudit(actor: AuthUser | null, e: AuditEntry): void {
  const known = AUDIT_EVENTS[e.action];
  const isUserChange = e.recordType === 'user';
  if (!known && !isUserChange) return;
  const after = (e.after ?? {}) as Record<string, unknown>;
  const { ip, path, ...rest } = after;
  securityEvent({
    action: isUserChange && !known ? `user_${e.action}` : e.action,
    category: known?.category ?? 'iam',
    outcome: known?.outcome ?? 'success',
    user: actor ? { id: actor.id, role: actor.role } : null,
    ip: typeof ip === 'string' ? ip : null,
    path: typeof path === 'string' ? path : null,
    // For user changes, only which fields changed — not their values.
    detail: isUserChange ? { target_user: e.recordId, fields: Object.keys(after) } : rest,
  });
}
