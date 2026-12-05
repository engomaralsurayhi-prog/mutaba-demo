import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { all, get, run, scalar } from '../server/db/connection';
import { dashboard } from '../server/repositories/dashboard';
import { listDeliverables } from '../server/repositories/deliverables';
import { listFacts } from '../server/repositories/facts';
import { listObservations } from '../server/repositories/observations';
import { listEmployees, listAttendance } from '../server/repositories/attendance';
import { countTransactions, createTransaction, getTransaction, listTransactions } from '../server/repositories/transactions';
import { createOrgUnit, updateOrgUnit } from '../server/repositories/orgUnits';
import { makeListQuery } from '../server/repositories/common';
import { unitSubtree } from '../server/scope/scope';
import { ctxFor, lq, seededDb, startServer, type TestServer } from './helpers';

const db = seededDb();
const unit = (code: string) => get<{ id: number }>(db, 'SELECT id FROM org_units WHERE code = ?', [code])!.id;

describe('organisation chart', () => {
  it('seeds the chart as a tree under one general administration', () => {
    expect(scalar(db, 'SELECT COUNT(*) FROM org_units WHERE parent_id IS NULL')).toBe(1);
    expect(unitSubtree(db, [unit('support')])).toEqual(expect.arrayContaining([unit('contracts'), unit('planning'), unit('quality'), unit('hajj')]));
    expect(unitSubtree(db, [unit('siteX')])).toEqual([unit('siteX'), unit('siteXom'), unit('siteXcrowd')].sort((a, b) => a - b));
  });
});

describe('unit scope is enforced on the server (acceptance criterion #3)', () => {
  const q = () => ctxFor(db, 'supervisor.quality');
  const quality = () => unitSubtree(db, [unit('quality')]);

  it('a section user sees only their section’s transactions', () => {
    const { rows, total } = listTransactions(q(), lq(q()));
    expect(total).toBeGreaterThan(0);
    expect(rows.every((r) => quality().includes(r.org_unit_id))).toBe(true);
    expect(total).toBe(scalar(db, 'SELECT COUNT(*) FROM transactions WHERE org_unit_id = ?', [unit('quality')]));
  });

  it('by-id fetch of another unit’s record is 404 (existence not leaked)', () => {
    const other = get<{ id: number }>(db, 'SELECT id FROM transactions WHERE org_unit_id = ?', [unit('planning')])!.id;
    expect(() => getTransaction(q(), other)).toThrow(expect.objectContaining({ status: 404 }));
  });

  it('every module is filtered: deliverables, observations, facts and the contract team stay with the planning section', () => {
    const c = q();
    expect(listDeliverables(c, lq(c)).total).toBe(0);
    expect(listObservations(c, lq(c)).total).toBe(0);
    expect(listFacts(c, lq(c)).total).toBe(0);
    expect(listEmployees(c, lq(c)).total).toBe(0);
    expect(listAttendance(c, lq(c)).total).toBe(0);
    const all_ = ctxFor(db, 'supervisor.all');
    expect(listEmployees(all_, lq(all_)).total).toBeGreaterThan(0);
  });

  it('cannot create a record in a unit outside the scope; default owner is the creator’s own unit', () => {
    const c = q();
    const input = { subject: 'اختبار وحدة', type: 'task' as const, site_id: 'X' };
    expect(() => createTransaction(c, { ...input, org_unit_id: unit('planning') })).toThrow(expect.objectContaining({ status: 403 }));
    const t = createTransaction(c, input);
    expect(t.org_unit_id).toBe(unit('quality'));
    expect(t.org_unit_name).toBe('قسم الجودة وخدمات المستفيدين');
  });
});

describe('global unit filter', () => {
  const a = () => ctxFor(db, 'supervisor.all');

  it('selects the unit and everything under it', () => {
    const ids = unitSubtree(db, [unit('siteY')]);
    const { rows, total } = listTransactions(a(), lq(a(), { unit: String(unit('siteY')) }));
    expect(total).toBe(scalar(db, `SELECT COUNT(*) FROM transactions WHERE org_unit_id IN (${ids.join(',')})`));
    expect(total).toBeGreaterThan(0);
    expect(rows.every((r) => ids.includes(r.org_unit_id))).toBe(true);
  });

  it('never widens the scope: a section user asking for another unit gets nothing', () => {
    const c = ctxFor(db, 'supervisor.quality');
    expect(listTransactions(c, lq(c, { unit: String(unit('siteY')) })).total).toBe(0);
  });

  it('every dashboard KPI count equals its drill-down list under a unit filter (criterion #1)', () => {
    const c = a();
    const u = String(unit('support'));
    const d = dashboard(c, { unit: u, period: 'all' });
    const tx = d.groups.flatMap((g) => g.kpis).filter((k) => k.link.startsWith('/transactions'));
    expect(tx.length).toBeGreaterThan(0);
    for (const k of tx) {
      const sp = new URLSearchParams(k.link.split('?')[1]);
      expect(sp.get('unit')).toBe(u);
      const params = Object.fromEntries(sp.entries());
      expect(countTransactions(c, makeListQuery(c.today, { ...params, period: 'all' }))).toBe(k.count);
      expect(listTransactions(c, makeListQuery(c.today, { ...params, period: 'all', pageSize: 500 })).total).toBe(k.count);
    }
  });
});

describe('administering the chart', () => {
  it('adds, renames and moves units with an audit trail, and refuses cycles', () => {
    const admin = ctxFor(db, 'admin.demo');
    const u = createOrgUnit(admin, { parent_id: unit('support'), name: 'قسم تجريبي', kind: 'section' });
    const child = createOrgUnit(admin, { parent_id: u.id, name: 'وحدة فرعية', kind: 'section' });
    expect(() => updateOrgUnit(admin, u.id, { parent_id: child.id })).toThrow(/وحداتها الفرعية/);
    expect(() => updateOrgUnit(admin, u.id, { active: false })).toThrow(/الفرعية أولاً/);
    updateOrgUnit(admin, u.id, { name: 'قسم تجريبي معدّل', parent_id: unit('siteZ') });
    expect(all(db, "SELECT action FROM audit_log WHERE record_type = 'org_unit' AND record_id = ?", [u.id]).length).toBe(2);
    expect(() => updateOrgUnit(admin, unit('root'), { active: false })).toThrow();
    expect(() => createOrgUnit(ctxFor(db, 'supervisor.all'), { parent_id: unit('root'), name: 'x', kind: 'office' })).toThrow(expect.objectContaining({ status: 403 }));
  });

  it('a closed unit takes no new records, even as the creator’s default', () => {
    const admin = ctxFor(db, 'admin.demo');
    updateOrgUnit(admin, unit('quality'), { active: false });
    expect(() => createTransaction(ctxFor(db, 'supervisor.quality'), { subject: 'x', type: 'task', site_id: 'X' })).toThrow(expect.objectContaining({ status: 403 }));
    expect(() => createTransaction(ctxFor(db, 'supervisor.all'), { subject: 'x', type: 'task', site_id: 'X', org_unit_id: unit('quality') })).toThrow(expect.objectContaining({ status: 400 }));
    updateOrgUnit(admin, unit('quality'), { active: true });
  });

  it('closing a unit keeps its records visible (deactivation hides nothing)', () => {
    const admin = ctxFor(db, 'admin.demo');
    const before = listTransactions(ctxFor(db, 'supervisor.all'), lq(admin)).total;
    updateOrgUnit(admin, unit('hajj'), { active: false });
    expect(listTransactions(ctxFor(db, 'supervisor.all'), lq(admin)).total).toBe(before);
    updateOrgUnit(admin, unit('hajj'), { active: true });
  });
});

describe('over HTTP', () => {
  let srv: TestServer;
  beforeAll(async () => {
    srv = await startServer(db);
  });
  afterAll(async () => {
    await srv.close();
  });

  it('reference lists the chart with what the user may open; user scopes by unit are audited as scope changes', async () => {
    const c = await srv.login('supervisor.quality');
    const ref = (await (await srv.api(c, '/api/reference')).json()) as { units: { id: number; allowed: boolean; path: string }[] };
    expect(ref.units.find((u) => u.id === unit('quality'))!.allowed).toBe(true);
    expect(ref.units.find((u) => u.id === unit('planning'))!.allowed).toBe(false);
    expect(ref.units.find((u) => u.id === unit('quality'))!.path).toContain('إدارة الدعم التشغيلي › ');
    const other = get<{ id: number }>(db, 'SELECT id FROM transactions WHERE org_unit_id = ?', [unit('planning')])!.id;
    expect((await srv.api(c, `/api/transactions/${other}`)).status).toBe(404);

    const admin = await srv.login('admin.demo');
    const uid = get<{ id: number }>(db, "SELECT id FROM users WHERE username = 'executor.demo'")!.id;
    const r = await srv.api(admin, `/api/admin/users/${uid}`, { method: 'PATCH', body: JSON.stringify({ scope_units: [String(unit('siteX'))], org_unit_id: unit('siteXom') }) });
    expect(r.status).toBe(200);
    expect(get(db, "SELECT id FROM audit_log WHERE record_type = 'user' AND record_id = ? AND action = 'scope_change'", [uid])).toBeDefined();
    expect((await srv.api(admin, `/api/admin/users/${uid}`, { method: 'PATCH', body: JSON.stringify({ scope_units: ['999999'] }) })).status).toBe(400);
    run(db, `UPDATE users SET scope_units = '["*"]', org_unit_id = ? WHERE id = ?`, [unit('planning'), uid]);
  });
});
