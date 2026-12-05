import { ALL, RECORD_TYPES, ROLES, type Role } from '../../shared/domain';
import { can, nationalIdHash, normalizeNationalId, revokeUserSessions } from '../auth/session';
import { diff, writeAudit } from '../audit/audit';
import { all, get, run, scalar, tx } from '../db/connection';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { Scope, Where } from '../scope/scope';
import type { Ctx } from './common';

export interface UserAdminRow {
  id: number;
  name: string;
  username: string;
  role: Role;
  title: string | null;
  active: number;
  is_demo: number;
  scope_sites: string;
  scope_departments: string;
  scope_record_types: string;
  last_login: string | null;
  created_at: string;
  /** Last 4 digits only — the national ID itself is never stored or returned. */
  national_id_last4: string | null;
  /** Invitation sign-in: whether the user has set a password + app, and whether an invitation is open. */
  has_credentials?: number;
  invite_pending?: number;
}

/** Every user column except the national ID hash, which never leaves the server. */
const USER_COLS = 'id, name, username, role, title, active, is_demo, scope_sites, scope_departments, scope_record_types, last_login, created_at, national_id_last4';

function requireAdmin(ctx: Ctx): void {
  if (!can(ctx.user, 'admin.manage')) throw forbidden('هذه الصفحة لمدير المنصة فقط');
}

export function listUsers(ctx: Ctx): UserAdminRow[] {
  requireAdmin(ctx);
  const now = new Date().toISOString();
  return all<UserAdminRow>(
    ctx.db,
    `SELECT ${USER_COLS},
       EXISTS (SELECT 1 FROM credentials c WHERE c.user_id = users.id) AS has_credentials,
       EXISTS (SELECT 1 FROM invites i WHERE i.user_id = users.id AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ?) AS invite_pending
     FROM users ORDER BY active DESC, role, name`,
    [now],
  );
}

function parseScopeList(v: unknown, allowed: readonly string[] | null, field: string): string[] {
  if (!Array.isArray(v) || !v.length) throw badRequest('يلزم تحديد النطاق', { field });
  const list = v.map(String);
  if (list.includes(ALL)) return [ALL];
  if (allowed) for (const x of list) if (!allowed.includes(x)) throw badRequest('قيمة نطاق غير صالحة', { field });
  return [...new Set(list)];
}

function validateUser(ctx: Ctx, body: Record<string, unknown>, partial: boolean) {
  const out: Record<string, string | number> = {};
  if (!partial || body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) throw badRequest('الحقل «الاسم» مطلوب', { field: 'name' });
    out.name = name;
  }
  if (!partial || body.username !== undefined) {
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    if (!/^[a-z0-9._-]{3,40}$/i.test(username)) throw badRequest('اسم الحساب يجب أن يكون بأحرف لاتينية وأرقام (3–40)', { field: 'username' });
    out.username = username;
  }
  if (!partial || body.role !== undefined) {
    if (!(ROLES as readonly unknown[]).includes(body.role)) throw badRequest('الدور غير صالح', { field: 'role' });
    out.role = body.role as string;
  }
  if (body.title !== undefined) out.title = typeof body.title === 'string' ? body.title.trim() : '';
  const siteIds = all<{ id: string }>(ctx.db, 'SELECT id FROM sites').map((s) => s.id);
  const deptIds = all<{ id: number }>(ctx.db, 'SELECT id FROM departments').map((d) => String(d.id));
  if (!partial || body.scope_sites !== undefined) out.scope_sites = JSON.stringify(parseScopeList(body.scope_sites, siteIds, 'scope_sites'));
  if (!partial || body.scope_departments !== undefined)
    out.scope_departments = JSON.stringify(parseScopeList(body.scope_departments, deptIds, 'scope_departments'));
  if (!partial || body.scope_record_types !== undefined)
    out.scope_record_types = JSON.stringify(parseScopeList(body.scope_record_types, RECORD_TYPES, 'scope_record_types'));
  if (body.active !== undefined) out.active = body.active ? 1 : 0;
  if (body.national_id !== undefined) {
    // Empty clears the mapping; otherwise it must be a valid national ID / iqama number.
    if (body.national_id === null || body.national_id === '') {
      out.national_id_hash = '';
      out.national_id_last4 = '';
    } else {
      const nid = normalizeNationalId(body.national_id);
      if (!nid) throw badRequest('رقم الهوية الوطنية أو الإقامة يجب أن يكون 10 أرقام ويبدأ بـ 1 أو 2', { field: 'national_id' });
      out.national_id_hash = nationalIdHash(nid);
      out.national_id_last4 = nid.slice(-4);
    }
  }
  return out;
}

function assertNationalIdFree(ctx: Ctx, hash: string | undefined, selfId: number | null): void {
  if (!hash) return;
  const other = get<{ id: number }>(ctx.db, 'SELECT id FROM users WHERE national_id_hash = ?', [hash]);
  if (other && other.id !== selfId) throw conflict('رقم الهوية مرتبط بمستخدم آخر');
}

/** Audit entries never carry the national ID hash; the last 4 digits are enough to trace a change. */
function auditSafe(o: Record<string, unknown>): Record<string, unknown> {
  const { national_id_hash: _h, ...rest } = o;
  return rest;
}

export function createUser(ctx: Ctx, body: Record<string, unknown>): UserAdminRow {
  requireAdmin(ctx);
  const v = validateUser(ctx, body, false);
  if (get(ctx.db, 'SELECT id FROM users WHERE username = ?', [v.username!])) throw conflict('اسم الحساب مستخدم مسبقاً');
  assertNationalIdFree(ctx, v.national_id_hash as string | undefined, null);
  return tx(ctx.db, () => {
    const { id } = run(
      ctx.db,
      `INSERT INTO users (name, username, role, title, active, is_demo, scope_sites, scope_departments, scope_record_types, national_id_hash, national_id_last4) VALUES (?,?,?,?,1,0,?,?,?,?,?)`,
      [v.name!, v.username!, v.role!, v.title ?? null, v.scope_sites!, v.scope_departments!, v.scope_record_types!, (v.national_id_hash as string) || null, (v.national_id_last4 as string) || null],
    );
    const row = get<UserAdminRow>(ctx.db, `SELECT ${USER_COLS} FROM users WHERE id = ?`, [id])!;
    writeAudit(ctx.db, ctx.user, { recordType: 'user', recordId: id, ref: row.username, action: 'create', after: auditSafe({ ...v }) });
    return row;
  });
}

export function updateUser(ctx: Ctx, id: number, body: Record<string, unknown>): UserAdminRow {
  requireAdmin(ctx);
  const before = get<UserAdminRow>(ctx.db, `SELECT ${USER_COLS} FROM users WHERE id = ?`, [id]);
  if (!before) throw notFound();
  const v = validateUser(ctx, body, true);
  if (v.username && v.username !== before.username && get(ctx.db, 'SELECT id FROM users WHERE username = ?', [v.username])) {
    throw conflict('اسم الحساب مستخدم مسبقاً');
  }
  if (id === ctx.user.id && (v.active === 0 || (v.role && v.role !== 'admin'))) {
    throw badRequest('لا يمكن تعطيل حسابك أو تغيير دورك بنفسك');
  }
  assertNationalIdFree(ctx, v.national_id_hash as string | undefined, id);
  const keys = Object.keys(v);
  if (!keys.length) return before;
  return tx(ctx.db, () => {
    run(ctx.db, `UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => (v[k] === '' && k.startsWith('national_id') ? null : v[k]!)), id]);
    const after = get<UserAdminRow>(ctx.db, `SELECT ${USER_COLS} FROM users WHERE id = ?`, [id])!;
    const d = diff(before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>);
    const scopeChanged = ['scope_sites', 'scope_departments', 'scope_record_types', 'role'].some((k) => d?.after && k in d.after);
    if (d) writeAudit(ctx.db, ctx.user, { recordType: 'user', recordId: id, ref: after.username, action: scopeChanged ? 'scope_change' : 'update', before: auditSafe(d.before), after: auditSafe(d.after) });
    // Disabling an account ends its sessions immediately (security review H1).
    if (before.active && !after.active) revokeUserSessions(ctx.db, id, 'user_disabled');
    return after;
  });
}

/** Preview of what a (proposed) scope can access — counts only, computed with the real scope engine. */
export function scopePreview(ctx: Ctx, body: Record<string, unknown>) {
  requireAdmin(ctx);
  const sites = parseScopeList(body.scope_sites, null, 'scope_sites');
  const departments = parseScopeList(body.scope_departments, null, 'scope_departments');
  const recordTypes = parseScopeList(body.scope_record_types, null, 'scope_record_types');
  const role = (ROLES as readonly unknown[]).includes(body.role) ? (body.role as Role) : 'supervisor';
  const scope = new Scope({ id: -1, name: 'preview', username: 'preview', role, isDemo: false, scope: { sites, departments, recordTypes } });
  const count = (table: string, alias: string, apply: (w: Where) => void) => {
    const w = new Where();
    apply(w);
    return scalar(ctx.db, `SELECT COUNT(*) FROM ${table} ${alias} ${w.sql()}`, w.params);
  };
  const res: Record<string, number | null> = {};
  res.transaction = scope.canType('transaction')
    ? count('transactions', 't', (w) => {
        scope.applySite(w, 't.site_id');
        scope.applyDept(w, 't.department_id');
      })
    : null;
  res.deliverable = scope.canType('deliverable') ? count('deliverables', 'd', (w) => scope.applyMultiSite(w, 'deliverable_sites', 'deliverable_id', 'd.id')) : null;
  res.attendance = scope.canType('attendance')
    ? count('attendance', 'a', (w) => {
        w.add('EXISTS (SELECT 1 FROM employees e WHERE e.id = a.employee_id AND ' + (scope.siteIds ? (scope.siteIds.length ? `e.site_id IN (${scope.siteIds.map(() => '?').join(',')})` : '0') : '1') + ')', ...(scope.siteIds ?? []));
      })
    : null;
  res.observation = scope.canType('observation')
    ? count('observations', 'o', (w) => {
        scope.applySite(w, 'o.site_id');
        scope.applyDept(w, 'o.department_id');
      })
    : null;
  res.fact = scope.canType('fact') ? count('facts', 'f', (w) => scope.applyMultiSite(w, 'fact_sites', 'fact_id', 'f.id')) : null;
  return { counts: res, note: role === 'executor' ? 'دور «منفذ» يرى فقط السجلات المسندة إليه ضمن هذا النطاق' : null };
}

/* ───────────────────────── reference lists ───────────────────────── */

export function updateSite(ctx: Ctx, id: string, body: Record<string, unknown>) {
  requireAdmin(ctx);
  const before = get<{ id: string; name: string }>(ctx.db, 'SELECT id, name FROM sites WHERE id = ?', [id]);
  if (!before) throw notFound();
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw badRequest('الحقل «الاسم» مطلوب', { field: 'name' });
  return tx(ctx.db, () => {
    run(ctx.db, 'UPDATE sites SET name = ? WHERE id = ?', [name, id]);
    writeAudit(ctx.db, ctx.user, { recordType: 'site', recordId: null, ref: id, action: 'update', before: { name: before.name }, after: { name }, sites: [id] });
    return { id, name };
  });
}

export function createDepartment(ctx: Ctx, body: Record<string, unknown>) {
  requireAdmin(ctx);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw badRequest('الحقل «الاسم» مطلوب', { field: 'name' });
  if (get(ctx.db, 'SELECT id FROM departments WHERE name = ?', [name])) throw conflict('الإدارة موجودة مسبقاً');
  return tx(ctx.db, () => {
    const { id } = run(ctx.db, 'INSERT INTO departments (name) VALUES (?)', [name]);
    writeAudit(ctx.db, ctx.user, { recordType: 'department', recordId: id, ref: name, action: 'create', after: { name } });
    return { id, name };
  });
}

export function updateDepartment(ctx: Ctx, id: number, body: Record<string, unknown>) {
  requireAdmin(ctx);
  const before = get<{ id: number; name: string }>(ctx.db, 'SELECT * FROM departments WHERE id = ?', [id]);
  if (!before) throw notFound();
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw badRequest('الحقل «الاسم» مطلوب', { field: 'name' });
  return tx(ctx.db, () => {
    run(ctx.db, 'UPDATE departments SET name = ? WHERE id = ?', [name, id]);
    writeAudit(ctx.db, ctx.user, { recordType: 'department', recordId: id, ref: name, action: 'update', before: { name: before.name }, after: { name } });
    return { id, name };
  });
}

export function listPositions(ctx: Ctx) {
  requireAdmin(ctx);
  return all<Record<string, unknown>>(
    ctx.db,
    `SELECT p.*, s.name AS site_name,
      (SELECT COUNT(*) FROM employees e WHERE e.position_id = p.id AND e.active = 1 AND e.approval_status = 'approved') AS approved_occupied
     FROM positions p LEFT JOIN sites s ON s.id = p.site_id ORDER BY p.site_id IS NOT NULL, p.site_id, p.category, p.title`,
  );
}

export function updatePosition(ctx: Ctx, id: number, body: Record<string, unknown>) {
  requireAdmin(ctx);
  const before = get<Record<string, unknown>>(ctx.db, 'SELECT * FROM positions WHERE id = ?', [id]);
  if (!before) throw notFound();
  const changes: Record<string, number | string | null> = {};
  if (body.required_count !== undefined) {
    const n = Number(body.required_count);
    if (!Number.isInteger(n) || n < 0 || n > 500) throw badRequest('العدد المطلوب غير صالح', { field: 'required_count' });
    changes.required_count = n;
  }
  for (const k of ['is_key', 'is_loaded', 'count_confirmed'] as const) if (body[k] !== undefined) changes[k] = body[k] ? 1 : 0;
  if (body.title !== undefined) {
    const t = typeof body.title === 'string' ? body.title.trim() : '';
    if (!t) throw badRequest('الحقل «المسمى» مطلوب', { field: 'title' });
    changes.title = t;
  }
  const keys = Object.keys(changes);
  if (!keys.length) return before;
  return tx(ctx.db, () => {
    run(ctx.db, `UPDATE positions SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => changes[k] ?? null), id]);
    const after = get<Record<string, unknown>>(ctx.db, 'SELECT * FROM positions WHERE id = ?', [id])!;
    const d = diff(before, after);
    if (d) writeAudit(ctx.db, ctx.user, { recordType: 'position', recordId: id, ref: String(after.title), action: 'update', before: d.before, after: d.after, sites: [after.site_id as string | null] });
    return after;
  });
}

/** Options for assignee pickers (names/roles only; no scoped data). */
export function userOptions(ctx: Ctx) {
  return all<{ id: number; name: string; role: Role }>(ctx.db, 'SELECT id, name, role FROM users WHERE active = 1 ORDER BY name').map((u) => ({
    ...u,
    self: u.id === ctx.user.id,
  }));
}
