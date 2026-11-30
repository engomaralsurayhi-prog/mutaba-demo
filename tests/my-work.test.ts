import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { all, get } from '../server/db/connection';
import { addDays } from '../server/lib/dates';
import { makeListQuery } from '../server/repositories/common';
import { listDeliverables } from '../server/repositories/deliverables';
import { listFacts } from '../server/repositories/facts';
import { myWork } from '../server/repositories/myWork';
import { listObservations } from '../server/repositories/observations';
import { createTransaction, listTransactions } from '../server/repositories/transactions';
import type { MyWorkPart, MyWorkResponse } from '../shared/types';
import { ctxFor, seededDb, startServer, type TestServer } from './helpers';
import type { Ctx } from '../server/repositories/common';

const db = seededDb();
const userId = (username: string) => get<{ id: number }>(db, 'SELECT id FROM users WHERE username = ?', [username])!.id;

/** Total of the list a part's drill-down link opens (same parsing as the client's useList). */
function listTotal(ctx: Ctx, part: MyWorkPart): number {
  const url = new URL(part.link, 'http://x');
  const p = Object.fromEntries(url.searchParams.entries());
  const q = makeListQuery(ctx.today, { site: p.site, kpi: p.kpi, owner: p.owner, format: 'all' });
  switch (url.pathname) {
    case '/transactions':
      return listTransactions(ctx, q).total;
    case '/observations':
      return listObservations(ctx, q).total;
    case '/deliverables':
      return listDeliverables(ctx, q).total;
    case '/facts':
      return listFacts(ctx, q).total;
    default:
      throw new Error(`unknown drilldown ${part.link}`);
  }
}

describe('my-work: chip counts equal drill-down list totals (criterion #1)', () => {
  for (const username of ['supervisor.all', 'supervisor.x', 'leader.demo', 'approver.demo', 'executor.demo', 'admin.demo']) {
    for (const site of [undefined, 'Y']) {
      it(`${username} / site=${site ?? 'all'}`, () => {
        const ctx = ctxFor(db, username);
        const w = myWork(ctx, { site });
        expect(w.chips.map((c) => c.key)).toEqual(['overdue', 'due_soon', 'awaiting']);
        for (const c of w.chips) {
          expect(c.count, c.key).toBe(c.parts.reduce((a, p) => a + p.count, 0));
          for (const part of c.parts) {
            expect(listTotal(ctx, part), `${c.key} → ${part.link}`).toBe(part.count);
            if (site) expect(new URL(part.link, 'http://x').searchParams.get('site')).toBe(site);
          }
        }
        expect(w.top.length).toBeLessThanOrEqual(5);
      });
    }
  }
});

describe('my-work: scoped to the logged-in user', () => {
  it('executor sees only his own items, and only his record types', () => {
    const ctx = ctxFor(db, 'executor.demo');
    const me = ctx.user.id;
    const w = myWork(ctx);
    expect(w.mode).toBe('personal');
    for (const c of w.chips) {
      for (const part of c.parts) {
        expect(['transaction', 'observation']).toContain(part.module);
        expect(new URL(part.link, 'http://x').searchParams.get('owner')).toBe(String(me));
      }
    }
    expect(w.top.length).toBeGreaterThan(0);
    for (const item of w.top) {
      if (item.module === 'transaction') {
        expect(get<{ owner_id: number }>(db, 'SELECT owner_id FROM transactions WHERE id = ?', [item.id])!.owner_id).toBe(me);
      } else {
        expect(item.module).toBe('observation');
        expect(get<{ follow_up_user_id: number }>(db, 'SELECT follow_up_user_id FROM observations WHERE id = ?', [item.id])!.follow_up_user_id).toBe(me);
      }
    }
    expect(w.actions.receiveDeliverable).toBe(false);
  });

  it('overdue chip counts exactly the overdue open transactions owned by me', () => {
    const ctx = ctxFor(db, 'executor.demo');
    const me = ctx.user.id;
    const expected = all(db, `SELECT id FROM transactions WHERE owner_id = ? AND status <> 'completed' AND due_date < ?`, [me, ctx.today]).length;
    const part = myWork(ctx).chips.find((c) => c.key === 'overdue')!.parts.find((p) => p.module === 'transaction')!;
    expect(part.count).toBe(expected);
  });

  it("another user's overdue task does not change my counts; one assigned to me does", () => {
    const sup = ctxFor(db, 'supervisor.all');
    const exec = ctxFor(db, 'executor.demo');
    const before = myWork(exec).chips.find((c) => c.key === 'overdue')!;
    const supBefore = myWork(sup).chips.find((c) => c.key === 'overdue')!.count;

    createTransaction(sup, { subject: 'اختبار — متأخرة على المشرف', type: 'task', site_id: 'X', due_date: addDays(sup.today, -3), owner_id: sup.user.id, next_step: 'متابعة' });
    expect(myWork(exec).chips.find((c) => c.key === 'overdue')!.count).toBe(before.count);
    expect(myWork(sup).chips.find((c) => c.key === 'overdue')!.count).toBe(supBefore + 1);

    const t = createTransaction(sup, { subject: 'اختبار — متأخرة على المنفذ', type: 'task', site_id: 'X', due_date: addDays(sup.today, -2), owner_id: exec.user.id, next_step: 'متابعة' });
    const after = myWork(exec);
    expect(after.chips.find((c) => c.key === 'overdue')!.count).toBe(before.count + 1);
    // Overdue records come first in the top list.
    expect(after.top[0]!.is_overdue).toBe(1);
    expect(after.top.some((i) => i.module === 'transaction' && i.id === t.id) || after.top.every((i) => i.is_overdue === 1)).toBe(true);
  });

  it('a site outside my scope yields nothing (never widened)', () => {
    const ctx = ctxFor(db, 'supervisor.x'); // scope: مسجد X only
    const w = myWork(ctx, { site: 'Y' });
    expect(w.chips.every((c) => c.count === 0)).toBe(true);
    expect(w.top).toEqual([]);
    expect(w.scopeText).not.toBe('كل المواقع');
  });

  it('top list is ordered by urgency: overdue first, then soonest due date', () => {
    const w = myWork(ctxFor(db, 'supervisor.all'));
    const dated = w.top.filter((i) => i.due_date);
    for (let i = 1; i < dated.length; i++) expect(dated[i - 1]!.due_date! <= dated[i]!.due_date!).toBe(true);
    const firstNotOverdue = w.top.findIndex((i) => !i.is_overdue);
    if (firstNotOverdue >= 0) expect(w.top.slice(firstNotOverdue).every((i) => !i.is_overdue)).toBe(true);
  });

  it('approver and leader get "بانتظار قرارك"; leader gets the executive view', () => {
    const appr = myWork(ctxFor(db, 'approver.demo'));
    const awaiting = appr.chips.find((c) => c.key === 'awaiting')!;
    expect(awaiting.label).toBe('بانتظار قرارك');
    const dl = awaiting.parts.find((p) => p.module === 'deliverable')!;
    expect(new URL(dl.link, 'http://x').searchParams.get('kpi')).toBe('awaiting_approval');
    expect(new URL(dl.link, 'http://x').searchParams.get('owner')).toBe(String(userId('approver.demo')));

    const lead = myWork(ctxFor(db, 'leader.demo'));
    expect(lead.mode).toBe('executive');
    expect(lead.chips.find((c) => c.key === 'awaiting')!.label).toBe('بانتظار قرارك');
    for (const c of lead.chips) for (const p of c.parts) expect(new URL(p.link, 'http://x').searchParams.get('owner')).toBeNull();
    expect(lead.actions).toEqual({ newTask: false, newObservation: false, receiveDeliverable: false });
  });
});

describe('GET /api/my-work', () => {
  let srv: TestServer;
  beforeAll(async () => {
    srv = await startServer(db);
  });
  afterAll(async () => {
    await srv.close();
  });

  it('requires a session and returns the caller-scoped panel', async () => {
    expect((await fetch(`${srv.url}/api/my-work`)).status).toBe(401);
    const cookie = await srv.login('executor.demo');
    const res = await srv.api(cookie, '/api/my-work');
    expect(res.status).toBe(200);
    const body = (await res.json()) as MyWorkResponse;
    const me = String(userId('executor.demo'));
    for (const c of body.chips) for (const p of c.parts) expect(new URL(p.link, 'http://x').searchParams.get('owner')).toBe(me);
    // The list endpoint behind each part returns the same total.
    for (const c of body.chips) {
      for (const p of c.parts) {
        const url = new URL(p.link, 'http://x');
        const api = `/api${url.pathname}?${url.searchParams.toString()}`;
        const list = (await (await srv.api(cookie, api)).json()) as { total: number };
        expect(list.total, api).toBe(p.count);
      }
    }
  });
});
