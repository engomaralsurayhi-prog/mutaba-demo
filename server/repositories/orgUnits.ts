import { ORG_UNIT_KINDS, type OrgUnitKind } from '../../shared/domain';
import { can } from '../auth/session';
import { diff, writeAudit } from '../audit/audit';
import { all, get, run, scalar, tx } from '../db/connection';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { unitSubtree } from '../scope/scope';
import type { Ctx } from './common';

/**
 * The organisation chart (phase 1 of the department-wide platform).
 * Names, levels and placement are data, edited by the platform administrator — never hard-coded.
 */
export interface OrgUnitRow {
  id: number;
  parent_id: number | null;
  code: string | null;
  name: string;
  kind: OrgUnitKind;
  site_id: string | null;
  sort: number;
  active: number;
}

export interface OrgUnitNode extends OrgUnitRow {
  depth: number;
  /** Full path, e.g. «الإدارة العامة … › إدارة الدعم التشغيلي › قسم العقود». */
  path: string;
  /** Inside the requesting user's unit scope. */
  allowed: boolean;
}

/** All units in tree order (parents before children, siblings by sort then name). */
export function orgUnitTree(ctx: Ctx): OrgUnitNode[] {
  const rows = all<OrgUnitRow>(ctx.db, 'SELECT id, parent_id, code, name, kind, site_id, sort, active FROM org_units ORDER BY sort, name');
  const children = new Map<number | null, OrgUnitRow[]>();
  for (const r of rows) {
    const k = rows.some((p) => p.id === r.parent_id) ? r.parent_id : null;
    children.set(k, [...(children.get(k) ?? []), r]);
  }
  const out: OrgUnitNode[] = [];
  const walk = (parent: number | null, depth: number, path: string[]) => {
    for (const r of children.get(parent) ?? []) {
      const p = [...path, r.name];
      out.push({ ...r, depth, path: p.join(' › '), allowed: ctx.scope.allowsUnit(r.id) });
      walk(r.id, depth + 1, p);
    }
  };
  walk(null, 0, []);
  return out;
}

function requireAdmin(ctx: Ctx): void {
  if (!can(ctx.user, 'admin.manage')) throw forbidden('هذه الصفحة لمدير المنصة فقط');
}

function siteOrNull(ctx: Ctx, v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  const id = String(v);
  if (!get(ctx.db, 'SELECT id FROM sites WHERE id = ?', [id])) throw badRequest('الموقع غير صالح', { field: 'site_id' });
  return id;
}

function kindOf(v: unknown): OrgUnitKind {
  if (!(ORG_UNIT_KINDS as readonly unknown[]).includes(v)) throw badRequest('مستوى الوحدة غير صالح', { field: 'kind' });
  return v as OrgUnitKind;
}

function nameOf(v: unknown): string {
  const name = typeof v === 'string' ? v.trim() : '';
  if (!name) throw badRequest('الحقل «الاسم» مطلوب', { field: 'name' });
  if (name.length > 120) throw badRequest('الاسم طويل جداً', { field: 'name' });
  return name;
}

function getUnit(ctx: Ctx, id: number): OrgUnitRow {
  const r = get<OrgUnitRow>(ctx.db, 'SELECT id, parent_id, code, name, kind, site_id, sort, active FROM org_units WHERE id = ?', [id]);
  if (!r) throw notFound();
  return r;
}

export function createOrgUnit(ctx: Ctx, body: Record<string, unknown>): OrgUnitRow {
  requireAdmin(ctx);
  const parentId = Number(body.parent_id);
  if (!Number.isInteger(parentId)) throw badRequest('الحقل «تتبع لـ» مطلوب', { field: 'parent_id' });
  const parent = getUnit(ctx, parentId);
  if (!parent.active) throw badRequest('لا يمكن الإضافة تحت وحدة معطّلة', { field: 'parent_id' });
  const name = nameOf(body.name);
  const kind = kindOf(body.kind);
  if (kind === 'general') throw badRequest('الإدارة العامة هي أعلى الهيكل فقط', { field: 'kind' });
  if (get(ctx.db, 'SELECT id FROM org_units WHERE parent_id = ? AND name = ?', [parentId, name])) throw conflict('توجد وحدة بالاسم نفسه تحت هذه الوحدة');
  const siteId = siteOrNull(ctx, body.site_id);
  return tx(ctx.db, () => {
    const sort = scalar(ctx.db, 'SELECT COALESCE(MAX(sort), 0) + 1 FROM org_units WHERE parent_id = ?', [parentId]);
    const { id } = run(ctx.db, 'INSERT INTO org_units (parent_id, name, kind, site_id, sort) VALUES (?,?,?,?,?)', [parentId, name, kind, siteId, sort]);
    const row = getUnit(ctx, id);
    writeAudit(ctx.db, ctx.user, { recordType: 'org_unit', recordId: id, ref: name, action: 'create', after: { parent_id: parentId, name, kind, site_id: siteId } });
    return row;
  });
}

export function updateOrgUnit(ctx: Ctx, id: number, body: Record<string, unknown>): OrgUnitRow {
  requireAdmin(ctx);
  const before = getUnit(ctx, id);
  const isRoot = before.parent_id === null;
  const changes: Record<string, string | number | null> = {};
  if (body.name !== undefined) changes.name = nameOf(body.name);
  if (body.kind !== undefined) {
    const kind = kindOf(body.kind);
    if (isRoot !== (kind === 'general')) throw badRequest('الإدارة العامة هي أعلى الهيكل فقط', { field: 'kind' });
    changes.kind = kind;
  }
  if (body.site_id !== undefined) changes.site_id = siteOrNull(ctx, body.site_id);
  if (body.sort !== undefined) {
    const n = Number(body.sort);
    if (!Number.isInteger(n) || n < 0 || n > 9999) throw badRequest('الترتيب غير صالح', { field: 'sort' });
    changes.sort = n;
  }
  if (body.parent_id !== undefined && Number(body.parent_id) !== before.parent_id) {
    if (isRoot) throw badRequest('لا يمكن نقل أعلى الهيكل');
    const parentId = Number(body.parent_id);
    const parent = getUnit(ctx, parentId);
    // No cycles: a unit cannot move under itself or one of its own sub-units.
    if (unitSubtree(ctx.db, [id]).includes(parent.id)) throw badRequest('لا يمكن نقل الوحدة تحت إحدى وحداتها الفرعية', { field: 'parent_id' });
    changes.parent_id = parentId;
  }
  if (body.active !== undefined) {
    const active = body.active ? 1 : 0;
    if (!active && isRoot) throw badRequest('لا يمكن تعطيل أعلى الهيكل');
    if (!active && scalar(ctx.db, 'SELECT COUNT(*) FROM org_units WHERE parent_id = ? AND active = 1', [id]) > 0) {
      throw badRequest('عطّل الوحدات الفرعية أولاً، أو انقلها إلى وحدة أخرى');
    }
    changes.active = active;
  }
  const name = (changes.name as string | undefined) ?? before.name;
  const parentFor = (changes.parent_id as number | undefined) ?? before.parent_id;
  if (changes.name !== undefined || changes.parent_id !== undefined) {
    const dup = get<{ id: number }>(ctx.db, 'SELECT id FROM org_units WHERE parent_id IS ? AND name = ? AND id <> ?', [parentFor, name, id]);
    if (dup) throw conflict('توجد وحدة بالاسم نفسه تحت هذه الوحدة');
  }
  const keys = Object.keys(changes);
  if (!keys.length) return before;
  return tx(ctx.db, () => {
    run(ctx.db, `UPDATE org_units SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => changes[k] ?? null), id]);
    const after = getUnit(ctx, id);
    const d = diff(before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>);
    if (d) writeAudit(ctx.db, ctx.user, { recordType: 'org_unit', recordId: id, ref: after.name, action: 'update', before: d.before, after: d.after });
    return after;
  });
}

/** Records owned by each unit (directly), for the admin tree. Counts only. */
export function orgUnitUsage(ctx: Ctx): Record<number, { users: number; records: number }> {
  requireAdmin(ctx);
  const out: Record<number, { users: number; records: number }> = {};
  const add = (rows: { id: number; n: number }[], key: 'users' | 'records') => {
    for (const r of rows) {
      out[r.id] ??= { users: 0, records: 0 };
      out[r.id]![key] += r.n;
    }
  };
  add(all(ctx.db, 'SELECT org_unit_id AS id, COUNT(*) AS n FROM users WHERE org_unit_id IS NOT NULL GROUP BY org_unit_id'), 'users');
  for (const t of ['transactions', 'deliverables', 'observations', 'facts']) add(all(ctx.db, `SELECT org_unit_id AS id, COUNT(*) AS n FROM ${t} GROUP BY org_unit_id`), 'records');
  return out;
}
