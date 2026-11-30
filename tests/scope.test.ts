import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { all } from '../server/db/connection';
import { listAttendance } from '../server/repositories/attendance';
import { listDeliverables } from '../server/repositories/deliverables';
import { listFacts } from '../server/repositories/facts';
import { listObservations } from '../server/repositories/observations';
import { getTransaction, listTransactions } from '../server/repositories/transactions';
import { ctxFor, lq, seededDb, startServer, type TestServer } from './helpers';

const db = seededDb();
let srv: TestServer;
beforeAll(async () => {
  srv = await startServer(db);
});
afterAll(async () => {
  await srv.close();
});

describe('server-side scope enforcement (criterion #3)', () => {
  const ctx = ctxFor(db, 'supervisor.x'); // scope: مسجد X only

  it('lists only records from the user scope', () => {
    const tx = listTransactions(ctx, lq(ctx)).rows;
    expect(tx.length).toBeGreaterThan(0);
    expect(tx.every((t) => t.site_id === 'X')).toBe(true);

    const obs = listObservations(ctx, lq(ctx)).rows;
    expect(obs.length).toBeGreaterThan(0);
    expect(obs.every((o) => o.site_id === 'X')).toBe(true);

    const dls = listDeliverables(ctx, lq(ctx)).rows;
    expect(dls.length).toBeGreaterThan(0);
    expect(dls.every((d) => d.site_ids.split(',').includes('X'))).toBe(true);

    const att = listAttendance(ctx, lq(ctx, { pageSize: 5000 })).rows;
    expect(att.length).toBeGreaterThan(0);
    expect(att.every((a) => a.site_id === 'X')).toBe(true);

    const facts = listFacts(ctx, lq(ctx)).rows;
    expect(facts.every((f) => f.site_ids.split(',').includes('X'))).toBe(true);
  });

  it('never widens scope when a different site filter is requested', () => {
    expect(listTransactions(ctx, lq(ctx, { site: 'Y' })).total).toBe(0);
    expect(listObservations(ctx, lq(ctx, { site: 'Z' })).total).toBe(0);
  });

  it('rejects by-id access to out-of-scope records in the repository', () => {
    const y = all<{ id: number }>(db, `SELECT id FROM transactions WHERE site_id = 'Y' LIMIT 1`)[0]!;
    expect(() => getTransaction(ctx, y.id)).toThrowError(/خارج نطاق/);
  });

  it('returns 404 over HTTP for direct links to out-of-scope records', async () => {
    const cookie = await srv.login('supervisor.x');
    const yTx = all<{ id: number }>(db, `SELECT id FROM transactions WHERE site_id = 'Y' LIMIT 1`)[0]!;
    const zObs = all<{ id: number }>(db, `SELECT id FROM observations WHERE site_id = 'Z' LIMIT 1`)[0]!;
    const yzDl = all<{ id: number }>(
      db,
      `SELECT d.id FROM deliverables d WHERE NOT EXISTS (SELECT 1 FROM deliverable_sites s WHERE s.deliverable_id = d.id AND s.site_id = 'X') LIMIT 1`,
    )[0]!;
    for (const path of [`/api/transactions/${yTx.id}`, `/api/observations/${zObs.id}`, `/api/deliverables/${yzDl.id}`]) {
      const res = await srv.api(cookie, path);
      expect(res.status, path).toBe(404);
    }
    const list = (await (await srv.api(cookie, '/api/transactions?site=Y')).json()) as { total: number };
    expect(list.total).toBe(0);
    const all2 = (await (await srv.api(cookie, '/api/transactions?pageSize=500')).json()) as { rows: { site_id: string }[] };
    expect(all2.rows.every((r) => r.site_id === 'X')).toBe(true);
  });

  it('restricts executors to records assigned to them and to permitted record types', async () => {
    const ex = ctxFor(db, 'executor.demo');
    const rows = listTransactions(ex, lq(ex)).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((t) => t.owner_id === ex.user.id || t.created_by === ex.user.id)).toBe(true);
    expect(() => listDeliverables(ex, lq(ex))).toThrowError();
    const cookie = await srv.login('executor.demo');
    expect((await srv.api(cookie, '/api/deliverables')).status).toBe(403);
  });

  it('blocks creating records in an out-of-scope site', async () => {
    const cookie = await srv.login('supervisor.x');
    const res = await srv.api(cookie, '/api/transactions', {
      method: 'POST',
      body: JSON.stringify({ subject: 'اختبار', type: 'task', site_id: 'Y', due_date: '2026-12-10' }),
    });
    expect(res.status).toBe(403);
  });

  it('requires authentication for the API', async () => {
    const res = await fetch(`${srv.url}/api/transactions`);
    expect(res.status).toBe(401);
  });
});
