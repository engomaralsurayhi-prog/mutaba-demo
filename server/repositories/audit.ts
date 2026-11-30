import { can } from '../auth/session';
import { all, scalar } from '../db/connection';
import { isValidIsoDate } from '../lib/dates';
import { forbidden } from '../lib/http';
import { Where } from '../scope/scope';
import { likeParam, limitClause, type AuditRow, type Ctx, type ListQuery } from './common';

/** Maps audit entity types to the scoped record type that governs visibility. */
const ENTITY_SCOPE: Record<string, string> = {
  transaction: 'transaction',
  meeting_decision: 'transaction',
  deliverable: 'deliverable',
  deliverable_version: 'deliverable',
  attendance: 'attendance',
  justification: 'attendance',
  employee: 'attendance',
  position: 'attendance',
  import_batch: 'attendance',
  observation: 'observation',
  fact: 'fact',
};

/**
 * Read-only audit query. Platform admins see everything; other authorized roles see entries
 * whose sites intersect their scope and whose record type is in scope. Counts are computed
 * after scoping so nothing leaks through totals.
 */
export function auditWhere(ctx: Ctx, lq: ListQuery): Where {
  if (!can(ctx.user, 'audit.view')) throw forbidden();
  const w = new Where();
  const isAdmin = ctx.user.role === 'admin';
  if (!isAdmin) {
    const types = Object.entries(ENTITY_SCOPE)
      .filter(([, rt]) => ctx.scope.canType(rt as 'transaction'))
      .map(([e]) => e);
    if (!can(ctx.user, 'facts.view')) {
      const i = types.indexOf('fact');
      if (i >= 0) types.splice(i, 1);
    }
    w.in('a.record_type', types);
    const ids = ctx.scope.siteIds;
    if (ids) {
      if (!ids.length) w.add('0');
      else w.add(`EXISTS (SELECT 1 FROM json_each(a.sites_json) j WHERE j.value IN (${ids.map(() => '?').join(',')}))`, ...ids);
    }
  }
  if (lq.site) w.add(`EXISTS (SELECT 1 FROM json_each(a.sites_json) j2 WHERE j2.value = ?)`, lq.site);
  if (lq.raw.user) w.add('a.user_id = ?', Number(lq.raw.user));
  if (lq.raw.role) w.add('a.role = ?', lq.raw.role);
  if (lq.raw.action) w.add('a.action = ?', lq.raw.action);
  if (lq.raw.record_type) w.add('a.record_type = ?', lq.raw.record_type);
  if (lq.raw.record_id) w.add('a.record_id = ?', Number(lq.raw.record_id));
  if (lq.raw.from && isValidIsoDate(lq.raw.from)) w.add('substr(a.at, 1, 10) >= ?', lq.raw.from);
  if (lq.raw.to && isValidIsoDate(lq.raw.to)) w.add('substr(a.at, 1, 10) <= ?', lq.raw.to);
  if (lq.range) w.add('substr(a.at, 1, 10) BETWEEN ? AND ?', lq.range.start, lq.range.end);
  if (lq.q) w.add(`(a.record_ref LIKE ? ESCAPE '\\' OR a.user_name LIKE ? ESCAPE '\\')`, likeParam(lq.q), likeParam(lq.q));
  return w;
}

export function listAudit(ctx: Ctx, lq: ListQuery): { total: number; rows: AuditRow[] } {
  const w = auditWhere(ctx, lq);
  const total = scalar(ctx.db, `SELECT COUNT(*) FROM audit_log a ${w.sql()}`, w.params);
  const dir = lq.sort === 'at' && lq.dir === 'asc' ? 'ASC' : 'DESC';
  const rows = all<AuditRow>(ctx.db, `SELECT a.* FROM audit_log a ${w.sql()} ORDER BY a.at ${dir}, a.id ${dir}${limitClause(lq)}`, w.params);
  return { total, rows };
}

export function auditFacets(ctx: Ctx) {
  if (!can(ctx.user, 'audit.view')) throw forbidden();
  return {
    users: all<{ id: number; name: string }>(ctx.db, 'SELECT id, name FROM users ORDER BY name'),
  };
}
