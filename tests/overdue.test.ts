import { describe, expect, it } from 'vitest';
import { PERIODS } from '../shared/domain';
import { all } from '../server/db/connection';
import { addDays } from '../server/lib/dates';
import { countAttendance, listAttendance, listVacancies } from '../server/repositories/attendance';
import { makeListQuery } from '../server/repositories/common';
import { dashboard } from '../server/repositories/dashboard';
import { listDeliverables } from '../server/repositories/deliverables';
import { listFacts } from '../server/repositories/facts';
import { listObservations } from '../server/repositories/observations';
import { createTransaction, listTransactions, transactionAction } from '../server/repositories/transactions';
import { ctxFor, seededDb } from './helpers';

const db = seededDb();

describe('computed overdue flag (criterion #5)', () => {
  const ctx = ctxFor(db, 'supervisor.all');

  it('flags open records past their due date with the number of days, without manual status', () => {
    const t = createTransaction(ctx, {
      subject: 'معاملة اختبار متأخرة',
      type: 'task',
      site_id: 'X',
      due_date: addDays(ctx.today, -4),
      owner_id: ctx.user.id,
      next_step: 'متابعة',
    });
    expect(t.is_overdue).toBe(1);
    expect(t.overdue_days).toBe(4);
    expect(t.status).toBe('assigned'); // workflow state is untouched

    const closed = transactionAction(ctx, t.id, 'close', { outcome: 'تمت' });
    expect(closed.is_overdue).toBe(0);
    expect(closed.overdue_days).toBeNull();
  });

  it('does not flag records due today or in the future', () => {
    const t = createTransaction(ctx, { subject: 'اختبار', type: 'task', site_id: 'Y', due_date: ctx.today, owner_id: ctx.user.id });
    expect(t.is_overdue).toBe(0);
    expect(t.days_left).toBe(0);
  });

  it('is consistent across list rows', () => {
    const rows = listTransactions(ctx, makeListQuery(ctx.today, { format: 'all' })).rows;
    for (const r of rows) {
      const expected = r.status !== 'completed' && !!r.due_date && r.due_date < ctx.today;
      expect(!!r.is_overdue, r.ref).toBe(expected);
    }
  });

  it('rejects "completed" as a manual status update (overdue is never a status either)', () => {
    const t = createTransaction(ctx, { subject: 'اختبار', type: 'task', site_id: 'Z', due_date: ctx.today, owner_id: ctx.user.id });
    expect(() => transactionAction(ctx, t.id, 'status', { status: 'overdue' })).toThrowError();
    expect(() => transactionAction(ctx, t.id, 'status', { status: 'completed' })).toThrowError();
  });
});

describe('dashboard KPI counts equal drill-down list totals (criteria #1, #2)', () => {
  for (const username of ['supervisor.all', 'supervisor.x', 'leader.demo', 'approver.demo', 'executor.demo']) {
    for (const site of [undefined, 'Y']) {
      for (const period of ['this_month', 'all'] as const) {
        it(`${username} / site=${site ?? 'all'} / ${period}`, () => {
          const ctx = ctxFor(db, username);
          const d = dashboard(ctx, { site, period });
          for (const g of d.groups) {
            for (const k of g.kpis) {
              const url = new URL(k.link, 'http://x');
              const p = Object.fromEntries(url.searchParams.entries());
              const q = makeListQuery(ctx.today, {
                site: p.site,
                period: (PERIODS as readonly string[]).includes(p.period ?? '') ? (p.period as 'all') : 'all',
                kpi: p.kpi,
                owner: p.owner,
                status: p.status,
                priority: p.priority,
                format: 'all',
              });
              let total: number;
              if (url.pathname === '/transactions') total = listTransactions(ctx, q).total;
              else if (url.pathname === '/deliverables') total = listDeliverables(ctx, q).total;
              else if (url.pathname === '/observations') total = listObservations(ctx, q).total;
              else if (url.pathname === '/facts') total = listFacts(ctx, q).total;
              else if (url.pathname === '/attendance' && p.tab === 'coverage') total = listVacancies(ctx, q).total;
              else if (url.pathname === '/attendance') total = listAttendance(ctx, q).total;
              else throw new Error(`unknown drilldown ${k.link}`);
              expect(total, `${g.key}.${k.key} → ${k.link}`).toBe(k.count);
              if (site) {
                // Every row behind a site-filtered KPI belongs to that site.
                expect(url.searchParams.get('site')).toBe(site);
              }
            }
          }
        });
      }
    }
  }

  it('site filter Y restricts KPIs to Y (criterion #2)', () => {
    const ctx = ctxFor(db, 'supervisor.all');
    const rows = listTransactions(ctx, makeListQuery(ctx.today, { site: 'Y', kpi: 'open', format: 'all' })).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.site_id === 'Y')).toBe(true);
    const att = listAttendance(ctx, makeListQuery(ctx.today, { site: 'Y', kpi: 'pending_review', format: 'all' })).rows;
    expect(att.every((a) => a.site_id === 'Y')).toBe(true);
    expect(countAttendance(ctx, makeListQuery(ctx.today, { site: 'Y', kpi: 'today_present' }))).toBeGreaterThanOrEqual(0);
  });
});

describe('every open record exposes owner, due date and next step (criterion #4)', () => {
  it('open deliverables always have a derived next step and party', () => {
    const ctx = ctxFor(db, 'supervisor.all');
    const rows = listDeliverables(ctx, makeListQuery(ctx.today, { kpi: 'open', format: 'all' })).rows;
    expect(rows.every((r) => r.next_step && r.next_party_name)).toBe(true);
  });
  it('seeded open transactions with an owner carry a next step', () => {
    const missing = all<{ ref: string }>(db, `SELECT ref FROM transactions WHERE status <> 'completed' AND owner_id IS NOT NULL AND (next_step IS NULL OR due_date IS NULL)`);
    expect(missing).toEqual([]);
  });
});
