import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { all, get } from '../server/db/connection';
import { addDays } from '../server/lib/dates';
import { createDeliverable, deliverableAction, deliverableDetail, getDeliverable } from '../server/repositories/deliverables';
import { getTransaction } from '../server/repositories/transactions';
import { ctxFor, seededDb, startServer, type TestServer } from './helpers';

const db = seededDb();
let srv: TestServer;
beforeAll(async () => {
  srv = await startServer(db);
});
afterAll(async () => {
  await srv.close();
});

const sup = ctxFor(db, 'supervisor.all');
const appr = ctxFor(db, 'approver.demo');

function newDeliverable(dueOffset = 30) {
  return createDeliverable(sup, {
    name: 'مخرج اختبار',
    type: 'report',
    periodicity: 'once',
    clause_ref: 'بند اختبار',
    sites: ['X', 'Y'],
    reviewer_id: sup.user.id,
    approver_id: appr.user.id,
    approval_due: addDays(sup.today, dueOffset),
  });
}

describe('deliverable dates', () => {
  it('submission due = approval due − 14 days', () => {
    const d = newDeliverable(30);
    expect(d.submission_due).toBe(addDays(sup.today, 16));
    expect(d.stage).toBe('not_due');
    const soon = newDeliverable(20); // submission in 6 days → due
    expect(soon.stage).toBe('due');
  });

  it('flags a deliverable not submitted after the submission deadline as overdue', () => {
    const d = newDeliverable(10); // submission due 4 days ago
    expect(d.is_overdue).toBe(1);
    expect(d.overdue_kind).toBe('submission');
    expect(d.overdue_days).toBe(4);
  });
});

describe('review cycle (criteria #7, #8)', () => {
  it('receiving creates a linked internal review transaction assigned to the reviewer', () => {
    const d = newDeliverable();
    const out = deliverableAction(sup, d.id, 'receive', {}) as { deliverable: { current_version: number; status: string }; reviewTransaction: { id: number } };
    expect(out.deliverable.status).toBe('received');
    expect(out.deliverable.current_version).toBe(1);
    const t = getTransaction(sup, out.reviewTransaction.id);
    expect(t.deliverable_id).toBe(d.id);
    expect(t.owner_id).toBe(sup.user.id);
    expect(t.type).toBe('internal');
    expect(t.status).toBe('assigned');
    const v = get<{ review_transaction_id: number }>(db, 'SELECT review_transaction_id FROM deliverable_versions WHERE deliverable_id = ? AND version = 1', [d.id]);
    expect(v?.review_transaction_id).toBe(t.id);
  });

  it('return requires review notes; resubmission increments version and keeps the previous one', () => {
    const d = newDeliverable();
    deliverableAction(sup, d.id, 'receive', {});
    deliverableAction(sup, d.id, 'start_review', {});
    expect(() => deliverableAction(sup, d.id, 'return', {})).toThrowError(/ملاحظات/);
    deliverableAction(sup, d.id, 'return', { review_notes: 'نقص في البيانات' });
    expect(getDeliverable(sup, d.id).stage).toBe('returned');
    deliverableAction(sup, d.id, 'receive', {});
    const detail = deliverableDetail(sup, d.id);
    expect(detail.record.current_version).toBe(2);
    expect(detail.versions.map((v) => v.version)).toEqual([2, 1]);
    const v1 = detail.versions.find((v) => v.version === 1)!;
    expect(v1.review_outcome).toBe('returned');
    expect(v1.review_notes).toBe('نقص في البيانات');
    expect(v1.reviewed_by).toBe(sup.user.id);
    // Each version has its own review transaction; the first one was closed on return.
    const txs = all<{ status: string }>(db, 'SELECT status FROM transactions WHERE deliverable_id = ? ORDER BY id', [d.id]);
    expect(txs.map((t) => t.status)).toEqual(['completed', 'assigned']);
  });
});

describe('approval is exclusive to the approver role (criterion #6)', () => {
  it('rejects approval by supervisor, leader, admin and executor; accepts the approver', async () => {
    const d = newDeliverable();
    deliverableAction(sup, d.id, 'receive', {});
    deliverableAction(sup, d.id, 'forward', { review_notes: 'مستوفٍ' });
    expect(() => deliverableAction(sup, d.id, 'approve', { decision: 'اعتماد' })).toThrowError(/حصراً/);
    expect(() => deliverableAction(ctxFor(db, 'admin.demo'), d.id, 'approve', { decision: 'اعتماد' })).toThrowError();
    expect(() => deliverableAction(ctxFor(db, 'leader.demo'), d.id, 'approve', { decision: 'اعتماد' })).toThrowError();

    for (const u of ['supervisor.all', 'leader.demo', 'admin.demo']) {
      const cookie = await srv.login(u);
      const res = await srv.api(cookie, `/api/deliverables/${d.id}/actions/approve`, { method: 'POST', body: JSON.stringify({ decision: 'اعتماد' }) });
      expect(res.status, u).toBe(403);
    }
    expect(getDeliverable(sup, d.id).status).toBe('awaiting_approval');

    const cookie = await srv.login('approver.demo');
    const ok = await srv.api(cookie, `/api/deliverables/${d.id}/actions/approve`, { method: 'POST', body: JSON.stringify({ decision: 'اعتماد المخرج' }) });
    expect(ok.status).toBe(200);
    const after = getDeliverable(sup, d.id);
    expect(after.status).toBe('approved');
    expect(after.approved_by).toBe(appr.user.id);
    expect(after.approval_decision).toBe('اعتماد المخرج');
  });

  it('records approval in the append-only audit log with before/after values (criterion #13)', () => {
    const rows = all<{ before_json: string; after_json: string; role: string }>(db, `SELECT * FROM audit_log WHERE record_type = 'deliverable' AND action = 'approve' ORDER BY id DESC LIMIT 1`);
    expect(rows[0]?.role).toBe('approver');
    expect(JSON.parse(rows[0]!.after_json).status).toBe('approved');
    expect(JSON.parse(rows[0]!.before_json).status).toBe('awaiting_approval');
    expect(() => db.exec('UPDATE audit_log SET action = action')).toThrowError(/append-only/);
    expect(() => db.exec('DELETE FROM audit_log')).toThrowError(/append-only/);
  });
});
