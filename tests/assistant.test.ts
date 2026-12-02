import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { all } from '../server/db/connection';
import { ask, normalizeAr } from '../server/repositories/assistant';
import { countDeliverables } from '../server/repositories/deliverables';
import { countTransactions } from '../server/repositories/transactions';
import { ctxFor, lq, seededDb, startServer, type TestServer } from './helpers';

const db = seededDb();
let srv: TestServer;
beforeAll(async () => {
  srv = await startServer(db);
});
afterAll(async () => {
  await srv.close();
});

describe('«اسأل متابعة» — rule-based assistant', () => {
  it('normalizes Arabic spelling variants', () => {
    expect(normalizeAr('المُتأخّرة')).toBe(normalizeAr('المتاخره'));
    expect(normalizeAr('إعتماد')).toBe('اعتماد');
  });

  it('answers "overdue for me" with counts equal to the lists its links open', () => {
    const ctx = ctxFor(db, 'supervisor.all');
    const res = ask(ctx, 'وش المتأخر عليّ؟');
    const tx = res.groups.find((g) => g.link.startsWith('/transactions'));
    expect(tx).toBeDefined();
    expect(tx!.link).toContain('kpi=overdue');
    expect(tx!.link).toContain(`owner=${ctx.user.id}`);
    expect(tx!.count).toBe(countTransactions(ctx, lq(ctx, { kpi: 'overdue', owner: String(ctx.user.id) })));
    expect(tx!.items.length).toBeLessThanOrEqual(5);
  });

  it('never returns records outside the user scope', () => {
    const ctx = ctxFor(db, 'supervisor.x'); // scope: موقع X only
    const res = ask(ctx, 'المعاملات المتأخرة في موقع Y');
    // The site filter cannot widen the scope: nothing from Y is visible to this user.
    for (const g of res.groups) for (const it of g.items) expect(it.meta).not.toContain('موقع Y');
    const all = ask(ctx, 'المعاملات المتأخرة');
    for (const g of all.groups) for (const it of g.items) expect(it.meta).toContain('موقع X');
  });

  it('looks up a record by reference only within scope', () => {
    const outOfScope = all<{ ref: string }>(db, "SELECT ref FROM transactions WHERE site_id = 'Y' LIMIT 1")[0]!.ref;
    const res = ask(ctxFor(db, 'supervisor.x'), `ما حالة ${outOfScope}؟`);
    expect(res.groups).toHaveLength(0);
    expect(res.answer).toContain('لم أجد');
    const found = ask(ctxFor(db, 'supervisor.all'), `ما حالة ${outOfScope}؟`);
    expect(found.groups[0]!.items[0]!.ref).toBe(outOfScope);
  });

  it('answers deliverables awaiting approval with the exact count', () => {
    const ctx = ctxFor(db, 'approver.demo');
    const res = ask(ctx, 'مخرجات بانتظار الاعتماد');
    const g = res.groups[0]!;
    expect(g.count).toBe(countDeliverables(ctx, lq(ctx, { kpi: 'awaiting_approval' })));
  });

  it('does not guess on unknown questions — it offers suggestions instead', () => {
    const res = ask(ctxFor(db, 'supervisor.all'), 'كم سعر الذهب اليوم؟');
    expect(res.groups).toHaveLength(0);
    expect(res.answer).toContain('لم أفهم');
    expect(res.suggestions.length).toBeGreaterThan(0);
  });

  it('shows no money anywhere and logs every question in the audit log', () => {
    const before = all<{ n: number }>(db, "SELECT COUNT(*) AS n FROM audit_log WHERE record_type = 'assistant'")[0]!.n;
    const res = ask(ctxFor(db, 'supervisor.all'), 'الوقائع التعاقدية');
    expect(JSON.stringify(res)).not.toMatch(/ريال|مبلغ قدره|SAR|غرامة قدرها/);
    const after = all<{ n: number }>(db, "SELECT COUNT(*) AS n FROM audit_log WHERE record_type = 'assistant'")[0]!.n;
    expect(after).toBe(before + 1);
  });

  it('is reachable over HTTP for a signed-in user and rejects anonymous calls', async () => {
    const anon = await fetch(`${srv.url}/api/assistant`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'ملخص' }) });
    expect(anon.status).toBe(401);
    const cookie = await srv.login('supervisor.all');
    const res = await srv.api(cookie, '/api/assistant', { method: 'POST', body: JSON.stringify({ question: 'ملخص وضعي' }) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { answer: string };
    expect(body.answer).toContain('ملخص');
  });
});
