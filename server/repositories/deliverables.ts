import {
  DL_STAGES,
  DL_TYPES,
  DUE_SOON_DAYS,
  PERIODICITIES,
  SUBMISSION_LEAD_DAYS,
  type DlStage,
  type DlStoredStatus,
} from '../../shared/domain';
import { can } from '../auth/session';
import { diff, writeAudit } from '../audit/audit';
import { all, get, run, scalar, tx } from '../db/connection';
import { isValidIsoDate, nowIso } from '../lib/dates';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { Where } from '../scope/scope';
import { attachmentsFor, commentsFor, likeParam, limitClause, lit, nextRef, resolveOrgUnit, timelineFor, type Ctx, type ListQuery } from './common';
import { addComment, insertTransaction, patchTransaction, reviewDueDate } from './transactions';
import { enqueueDeliverableNotice } from '../telegram/outbox';

export interface DeliverableRow {
  id: number;
  ref: string;
  name: string;
  type: string;
  periodicity: string;
  clause_ref: string | null;
  submitter_name: string | null;
  reviewer_id: number | null;
  reviewer_name: string | null;
  approver_id: number | null;
  approver_name: string | null;
  approval_due: string | null;
  submission_due: string | null;
  schedule_source: string | null;
  status: DlStoredStatus;
  stage: DlStage;
  current_version: number;
  received_date: string | null;
  review_date: string | null;
  approved_date: string | null;
  approved_by: number | null;
  approved_by_name: string | null;
  approval_decision: string | null;
  org_unit_id: number;
  org_unit_name: string | null;
  site_ids: string; // comma separated
  site_names: string;
  is_overdue: number;
  overdue_kind: 'submission' | 'approval' | null;
  overdue_days: number | null;
  days_left: number | null;
  next_step: string;
  next_party_name: string;
  created_at: string;
  updated_at: string;
}

const SUB = `date(d.approval_due, '-${SUBMISSION_LEAD_DAYS} days')`;

export function stageExpr(today: string): string {
  const T = lit(today);
  return `(CASE WHEN d.status = 'pending' THEN
      CASE WHEN d.approval_due IS NOT NULL AND ${SUB} <= date(${T}, '+${DUE_SOON_DAYS} days') THEN 'due' ELSE 'not_due' END
    ELSE d.status END)`;
}

function subOverdue(today: string): string {
  return `(d.status = 'pending' AND d.approval_due IS NOT NULL AND ${SUB} < ${lit(today)})`;
}
function apprOverdue(today: string): string {
  return `(d.status <> 'approved' AND d.approval_due IS NOT NULL AND d.approval_due < ${lit(today)})`;
}
export function dlOverdueExpr(today: string): string {
  return `(${subOverdue(today)} OR ${apprOverdue(today)})`;
}

function selectSql(today: string): string {
  const T = lit(today);
  return `SELECT d.*, ${SUB} AS submission_due, ${stageExpr(today)} AS stage,
    ru.name AS reviewer_name, au.name AS approver_name, abu.name AS approved_by_name,
    (SELECT ou.name FROM org_units ou WHERE ou.id = d.org_unit_id) AS org_unit_name,
    (SELECT group_concat(site_id, ',') FROM (SELECT ds.site_id FROM deliverable_sites ds WHERE ds.deliverable_id = d.id ORDER BY ds.site_id)) AS site_ids,
    (SELECT group_concat(name, '، ') FROM (SELECT s.name FROM deliverable_sites ds JOIN sites s ON s.id = ds.site_id WHERE ds.deliverable_id = d.id ORDER BY s.sort)) AS site_names,
    CASE WHEN ${dlOverdueExpr(today)} THEN 1 ELSE 0 END AS is_overdue,
    CASE WHEN ${apprOverdue(today)} THEN 'approval' WHEN ${subOverdue(today)} THEN 'submission' END AS overdue_kind,
    CASE WHEN ${apprOverdue(today)} THEN CAST(julianday(${T}) - julianday(d.approval_due) AS INTEGER)
         WHEN ${subOverdue(today)} THEN CAST(julianday(${T}) - julianday(${SUB}) AS INTEGER) END AS overdue_days,
    CASE WHEN d.status = 'pending' AND d.approval_due IS NOT NULL AND ${SUB} >= ${T} THEN CAST(julianday(${SUB}) - julianday(${T}) AS INTEGER)
         WHEN d.status NOT IN ('pending','approved') AND d.approval_due >= ${T} THEN CAST(julianday(d.approval_due) - julianday(${T}) AS INTEGER) END AS days_left
  FROM deliverables d
  LEFT JOIN users ru ON ru.id = d.reviewer_id
  LEFT JOIN users au ON au.id = d.approver_id
  LEFT JOIN users abu ON abu.id = d.approved_by`;
}

/** Next step / waiting party are derived from the workflow state so they are never missing. */
function decorate(r: DeliverableRow): DeliverableRow {
  const map: Record<string, [string, string]> = {
    not_due: ['تقديم المخرج قبل موعد التقديم', 'الطرف الثاني'],
    due: ['تقديم المخرج قبل موعد التقديم', 'الطرف الثاني'],
    received: ['بدء مراجعة المخرج', 'الطرف الأول — المراجع'],
    under_review: ['استكمال المراجعة ورفعها للاعتماد أو إعادتها', 'الطرف الأول — المراجع'],
    returned: ['استكمال الملاحظات وإعادة التقديم', 'الطرف الثاني'],
    awaiting_approval: ['اتخاذ قرار الاعتماد', 'الطرف الأول — المعتمد'],
    approved: ['—', '—'],
  };
  const [step, party] = map[r.stage] ?? ['—', '—'];
  r.next_step = step;
  r.next_party_name = party;
  r.site_ids = r.site_ids ?? '';
  r.site_names = r.site_names ?? '';
  return r;
}

export function dlKpiPredicate(kpi: string, today: string): string | null {
  const st = stageExpr(today);
  switch (kpi) {
    case 'not_due':
    case 'due':
      return `${st} = '${kpi}'`;
    case 'received':
    case 'under_review':
    case 'returned':
    case 'awaiting_approval':
    case 'approved':
      return `d.status = '${kpi}'`;
    case 'fp_approvals':
      return `d.status = 'awaiting_approval'`;
    case 'overdue':
      return dlOverdueExpr(today);
    case 'open':
      return `d.status <> 'approved'`;
    case 'in_review_cycle':
      return `d.status IN ('received','under_review','awaiting_approval')`;
    case 'approved_on_time':
      return `d.status = 'approved' AND d.approval_due IS NOT NULL AND d.approved_date <= d.approval_due`;
    case 'approved_dated':
      return `d.status = 'approved' AND d.approval_due IS NOT NULL`;
    case 'due_14':
      return `d.status = 'pending' AND d.approval_due IS NOT NULL AND ${SUB} >= ${lit(today)} AND ${SUB} <= date(${lit(today)}, '+14 days')`;
    default:
      return null;
  }
}

function scopeWhere(ctx: Ctx, requestedSite?: string, requestedUnit?: string): Where {
  ctx.scope.assertType('deliverable');
  const w = new Where();
  ctx.scope.applyMultiSite(w, 'deliverable_sites', 'deliverable_id', 'd.id', requestedSite);
  ctx.scope.applyUnit(w, 'd.org_unit_id', requestedUnit);
  if (ctx.scope.assignedOnly) w.add('(d.reviewer_id = ? OR d.approver_id = ?)', ctx.user.id, ctx.user.id);
  return w;
}

export function dlWhere(ctx: Ctx, lq: ListQuery): Where {
  const w = scopeWhere(ctx, lq.site, lq.unit);
  if (lq.range) w.add(`(d.status <> 'approved' OR d.approved_date >= ?)`, lq.range.start);
  const stage = lq.status ?? lq.tab;
  if (stage && stage !== 'all' && (DL_STAGES as readonly string[]).includes(stage)) w.add(`${stageExpr(ctx.today)} = ?`, stage);
  if (lq.type && (DL_TYPES as readonly string[]).includes(lq.type)) w.add('d.type = ?', lq.type);
  if (lq.owner) w.add('(d.reviewer_id = ? OR d.approver_id = ?)', Number(lq.owner), Number(lq.owner));
  if (lq.raw.overdue === '1') w.add(dlOverdueExpr(ctx.today));
  if (lq.q) w.add(`(d.name LIKE ? ESCAPE '\\' OR d.ref LIKE ? ESCAPE '\\' OR d.clause_ref LIKE ? ESCAPE '\\')`, likeParam(lq.q), likeParam(lq.q), likeParam(lq.q));
  if (lq.kpi) {
    const p = dlKpiPredicate(lq.kpi, ctx.today);
    if (p) w.add(p);
  }
  return w;
}

const SORTS: Record<string, string> = {
  ref: 'd.ref',
  name: 'd.name',
  approval_due: 'd.approval_due',
  submission_due: 'd.approval_due',
  status: 'd.status',
  current_version: 'd.current_version',
  updated_at: 'd.updated_at',
};

export function listDeliverables(ctx: Ctx, lq: ListQuery): { total: number; rows: DeliverableRow[] } {
  const w = dlWhere(ctx, lq);
  const total = scalar(ctx.db, `SELECT COUNT(*) FROM deliverables d ${w.sql()}`, w.params);
  const sortCol = lq.sort && Object.hasOwn(SORTS, lq.sort) ? SORTS[lq.sort] : undefined;
  const order = sortCol
    ? `${sortCol} ${lq.dir === 'desc' ? 'DESC' : 'ASC'}, d.id`
    : `is_overdue DESC, (d.status = 'approved') ASC, d.approval_due IS NULL, d.approval_due ASC, d.id`;
  const rows = all<DeliverableRow>(ctx.db, `${selectSql(ctx.today)} ${w.sql()} ORDER BY ${order}${limitClause(lq)}`, w.params).map(decorate);
  return { total, rows };
}

export function countDeliverables(ctx: Ctx, lq: ListQuery): number {
  if (!ctx.scope.canType('deliverable')) return 0;
  const w = dlWhere(ctx, lq);
  return scalar(ctx.db, `SELECT COUNT(*) FROM deliverables d ${w.sql()}`, w.params);
}

export function getDeliverable(ctx: Ctx, id: number): DeliverableRow {
  const w = scopeWhere(ctx);
  w.add('d.id = ?', id);
  const row = get<DeliverableRow>(ctx.db, `${selectSql(ctx.today)} ${w.sql()}`, w.params);
  if (!row) throw notFound();
  return decorate(row);
}

export interface VersionRow {
  id: number;
  deliverable_id: number;
  version: number;
  received_date: string;
  received_by: number | null;
  received_by_name: string | null;
  review_transaction_id: number | null;
  review_transaction_ref: string | null;
  review_outcome: 'returned' | 'accepted' | null;
  review_notes: string | null;
  reviewed_by: number | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  second_party_reply: string | null;
  created_at: string;
}

function versions(ctx: Ctx, id: number): VersionRow[] {
  return all<VersionRow>(
    ctx.db,
    `SELECT v.*, ru.name AS received_by_name, rv.name AS reviewed_by_name, t.ref AS review_transaction_ref
     FROM deliverable_versions v
     LEFT JOIN users ru ON ru.id = v.received_by
     LEFT JOIN users rv ON rv.id = v.reviewed_by
     LEFT JOIN transactions t ON t.id = v.review_transaction_id
     WHERE v.deliverable_id = ? ORDER BY v.version DESC`,
    [id],
  );
}

export function dlPermissions(ctx: Ctx, r: DeliverableRow) {
  const review = can(ctx.user, 'deliverable.review');
  return {
    receive: review && (r.status === 'pending' || r.status === 'returned'),
    startReview: review && r.status === 'received',
    returnForCompletion: review && ['received', 'under_review', 'awaiting_approval'].includes(r.status),
    forwardForApproval: review && ['received', 'under_review'].includes(r.status),
    // Approval is exclusive to the "معتمد" role (criterion #6).
    approve: ctx.user.role === 'approver' && can(ctx.user, 'deliverable.approve') && ['awaiting_approval', 'under_review'].includes(r.status),
    recordReply: can(ctx.user, 'records.update') && r.current_version > 0 && r.status !== 'approved',
    edit: can(ctx.user, 'records.create') && ctx.user.role !== 'executor' && r.status !== 'approved',
  };
}

export function deliverableDetail(ctx: Ctx, id: number) {
  const record = getDeliverable(ctx, id);
  const vers = versions(ctx, id);
  const vAttachments = attachmentsFor(ctx.db, 'deliverable_version', vers.map((v) => v.id));
  const reviewTx = ctx.scope.canType('transaction')
    ? all<{ id: number; ref: string; subject: string; status: string; owner_name: string | null; site_id: string }>(
        ctx.db,
        `SELECT t.id, t.ref, t.subject, t.status, u.name AS owner_name, t.site_id FROM transactions t LEFT JOIN users u ON u.id = t.owner_id
         WHERE t.deliverable_id = ? ORDER BY t.id DESC`,
        [id],
      ).filter((t) => ctx.scope.allowsSite(t.site_id))
    : [];
  const facts = ctx.scope.canType('fact') && can(ctx.user, 'facts.view')
    ? all<{ id: number; ref: string; clause: string; status: string }>(
        ctx.db,
        `SELECT f.id, f.ref, f.clause, f.status FROM facts f JOIN fact_evidence e ON e.fact_id = f.id WHERE e.record_type = 'deliverable' AND e.record_id = ?`,
        [id],
      )
    : [];
  return {
    record,
    versions: vers.map((v) => ({ ...v, attachments: vAttachments.filter((a) => a.record_id === v.id) })),
    attachments: attachmentsFor(ctx.db, 'deliverable', [id]),
    reviewTransactions: reviewTx,
    facts,
    comments: commentsFor(ctx.db, 'deliverable', id),
    timeline: timelineFor(ctx.db, [
      { type: 'deliverable', ids: [id] },
      { type: 'deliverable_version', ids: vers.map((v) => v.id) },
    ]),
    permissions: dlPermissions(ctx, record),
  };
}

function snapshot(r: DeliverableRow): Record<string, unknown> {
  return {
    name: r.name,
    org_unit_id: r.org_unit_id,
    type: r.type,
    periodicity: r.periodicity,
    clause_ref: r.clause_ref,
    submitter_name: r.submitter_name,
    reviewer_id: r.reviewer_id,
    approver_id: r.approver_id,
    approval_due: r.approval_due,
    submission_due: r.submission_due,
    status: r.status,
    current_version: r.current_version,
    received_date: r.received_date,
    review_date: r.review_date,
    approved_date: r.approved_date,
    approved_by: r.approved_by,
    approval_decision: r.approval_decision,
    sites: r.site_ids,
  };
}

function sitesOf(r: DeliverableRow): string[] {
  return r.site_ids ? r.site_ids.split(',') : [];
}

function patch(ctx: Ctx, before: DeliverableRow, changes: Record<string, string | number | null>, action: string): DeliverableRow {
  const keys = Object.keys(changes);
  run(ctx.db, `UPDATE deliverables SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [
    ...keys.map((k) => changes[k] ?? null),
    nowIso(),
    before.id,
  ]);
  const after = getDeliverable(ctx, before.id);
  const d = diff(snapshot(before), snapshot(after));
  writeAudit(ctx.db, ctx.user, {
    recordType: 'deliverable',
    recordId: before.id,
    ref: before.ref,
    action,
    before: d?.before ?? null,
    after: d?.after ?? null,
    sites: sitesOf(after),
  });
  return after;
}

function currentVersion(ctx: Ctx, r: DeliverableRow): VersionRow | undefined {
  return versions(ctx, r.id).find((v) => v.version === r.current_version);
}

function assertUserRole(ctx: Ctx, id: number | null, roles: string[], field: string): void {
  if (id == null) return;
  const u = get<{ role: string }>(ctx.db, 'SELECT role FROM users WHERE id = ? AND active = 1', [id]);
  if (!u || !roles.includes(u.role)) throw badRequest('المستخدم المحدد لا يحمل الدور المطلوب', { field });
}

export function createDeliverable(ctx: Ctx, body: Record<string, unknown>): DeliverableRow {
  ctx.scope.assertType('deliverable');
  if (!can(ctx.user, 'records.create') || ctx.user.role === 'executor') throw forbidden();
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw badRequest('الحقل «الاسم» مطلوب', { field: 'name' });
  const type = String(body.type ?? '');
  if (!(DL_TYPES as readonly string[]).includes(type)) throw badRequest('نوع المخرج غير صالح', { field: 'type' });
  const periodicity = String(body.periodicity ?? 'once');
  if (!(PERIODICITIES as readonly string[]).includes(periodicity)) throw badRequest('الدورية غير صالحة', { field: 'periodicity' });
  const approvalDue = body.approval_due ? String(body.approval_due) : null;
  if (approvalDue && !isValidIsoDate(approvalDue)) throw badRequest('تاريخ غير صالح', { field: 'approval_due' });
  const sites = Array.isArray(body.sites) ? body.sites.map(String) : [];
  if (!sites.length) throw badRequest('يلزم اختيار موقع واحد على الأقل', { field: 'sites' });
  for (const s of sites) if (!ctx.scope.allowsSite(s)) throw forbidden('الموقع خارج نطاق صلاحيتك');
  const unitId = resolveOrgUnit(ctx, body.org_unit_id);
  const reviewerId = body.reviewer_id ? Number(body.reviewer_id) : null;
  const approverId = body.approver_id ? Number(body.approver_id) : null;
  assertUserRole(ctx, reviewerId, ['supervisor', 'approver'], 'reviewer_id');
  assertUserRole(ctx, approverId, ['approver'], 'approver_id');
  return tx(ctx.db, () => {
    const now = nowIso();
    const ref = nextRef(ctx.db, 'deliverables', 'DL', ctx.today.slice(0, 4));
    const { id } = run(
      ctx.db,
      `INSERT INTO deliverables (ref, name, type, periodicity, clause_ref, submitter_name, reviewer_id, approver_id, approval_due, schedule_source, status, created_by, created_at, updated_at, org_unit_id)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'pending', ?,?,?,?)`,
      [
        ref,
        name,
        type,
        periodicity,
        typeof body.clause_ref === 'string' ? body.clause_ref.trim() || null : null,
        typeof body.submitter_name === 'string' ? body.submitter_name.trim() || null : null,
        reviewerId,
        approverId,
        approvalDue,
        typeof body.schedule_source === 'string' ? body.schedule_source.trim() || null : null,
        ctx.user.id,
        now,
        now,
        unitId,
      ],
    );
    for (const s of sites) run(ctx.db, 'INSERT INTO deliverable_sites (deliverable_id, site_id) VALUES (?,?)', [id, s]);
    const row = getDeliverable(ctx, id);
    writeAudit(ctx.db, ctx.user, { recordType: 'deliverable', recordId: id, ref, action: 'create', after: snapshot(row), sites });
    return row;
  });
}

export function updateDeliverable(ctx: Ctx, id: number, body: Record<string, unknown>): DeliverableRow {
  const r = getDeliverable(ctx, id);
  if (!dlPermissions(ctx, r).edit) throw forbidden();
  const changes: Record<string, string | number | null> = {};
  for (const k of ['name', 'clause_ref', 'submitter_name', 'schedule_source'] as const) {
    if (body[k] !== undefined) changes[k] = body[k] === null ? null : String(body[k]).trim() || null;
  }
  if (changes.name === null) throw badRequest('الحقل «الاسم» مطلوب', { field: 'name' });
  if (body.approval_due !== undefined) {
    if (body.approval_due !== null && body.approval_due !== '' && !isValidIsoDate(body.approval_due)) throw badRequest('تاريخ غير صالح', { field: 'approval_due' });
    changes.approval_due = (body.approval_due as string) || null;
  }
  if (body.reviewer_id !== undefined) {
    const v = body.reviewer_id ? Number(body.reviewer_id) : null;
    assertUserRole(ctx, v, ['supervisor', 'approver'], 'reviewer_id');
    changes.reviewer_id = v;
  }
  if (body.approver_id !== undefined) {
    const v = body.approver_id ? Number(body.approver_id) : null;
    assertUserRole(ctx, v, ['approver'], 'approver_id');
    changes.approver_id = v;
  }
  if (!Object.keys(changes).length) return r;
  return tx(ctx.db, () => patch(ctx, r, changes, 'update'));
}

/** Picks the site used for the auto-created review transaction (first site within the actor's scope). */
function reviewSite(ctx: Ctx, r: DeliverableRow): string {
  const sites = sitesOf(r);
  const s = sites.find((x) => ctx.scope.allowsSite(x));
  if (!s) throw forbidden('الموقع خارج نطاق صلاحيتك');
  return s;
}

function closeReviewTx(ctx: Ctx, txId: number | null, outcome: string): void {
  if (!txId) return;
  const t = get<{ status: string }>(ctx.db, 'SELECT status FROM transactions WHERE id = ?', [txId]);
  if (!t || t.status === 'completed') return;
  patchTransaction(ctx, txId, { status: 'completed', closed_date: ctx.today, outcome, next_step: null }, 'close');
}

export function deliverableAction(ctx: Ctx, id: number, action: string, body: Record<string, unknown>) {
  const r = getDeliverable(ctx, id);
  const perms = dlPermissions(ctx, r);
  const text = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '');

  return tx(ctx.db, () => {
    switch (action) {
      case 'receive': {
        // Receipt (or re-submission after "معاد للاستكمال") → new version + linked internal review transaction (criteria #7, #8).
        if (!perms.receive) throw r.status === 'approved' ? conflict('المخرج معتمد') : forbidden();
        const receivedDate = body.received_date ? String(body.received_date) : ctx.today;
        if (!isValidIsoDate(receivedDate)) throw badRequest('تاريخ غير صالح', { field: 'received_date' });
        const version = r.current_version + 1;
        const { id: versionId } = run(
          ctx.db,
          'INSERT INTO deliverable_versions (deliverable_id, version, received_date, received_by, created_at) VALUES (?,?,?,?,?)',
          [id, version, receivedDate, ctx.user.id, nowIso()],
        );
        const reviewTx = insertTransaction(
          ctx,
          {
            subject: `مراجعة المخرج «${r.name}» — الإصدار ${version}`,
            type: 'internal',
            site_id: reviewSite(ctx, r),
            org_unit_id: r.org_unit_id,
            related_party: 'الطرف الثاني',
            received_date: receivedDate,
            due_date: reviewDueDate(ctx.today, r.approval_due),
            priority: r.is_overdue ? 'high' : 'medium',
            owner_id: r.reviewer_id,
            next_party: 'first_party',
            next_party_name: 'المراجع',
            next_step: 'مراجعة المخرج وإبداء الملاحظات',
            deliverable_id: id,
            status: r.reviewer_id ? 'assigned' : 'new',
          },
          'create',
        );
        run(ctx.db, 'UPDATE deliverable_versions SET review_transaction_id = ? WHERE id = ?', [reviewTx.id, versionId]);
        writeAudit(ctx.db, ctx.user, {
          recordType: 'deliverable_version',
          recordId: versionId,
          ref: `${r.ref} v${version}`,
          action: 'create',
          after: { version, received_date: receivedDate, review_transaction: reviewTx.ref },
          sites: sitesOf(r),
        });
        if (text('note')) addComment(ctx, 'deliverable', id, text('note'), 'note', sitesOf(r));
        const updated = patch(ctx, r, { status: 'received', current_version: version, received_date: receivedDate, review_date: null }, 'receive');
        enqueueDeliverableNotice(ctx, r.reviewer_id, 'review', id, r.ref);
        return { deliverable: updated, reviewTransaction: reviewTx, versionId };
      }
      case 'start_review': {
        if (!perms.startReview) throw forbidden();
        const v = currentVersion(ctx, r);
        if (v?.review_transaction_id) {
          const t = get<{ status: string }>(ctx.db, 'SELECT status FROM transactions WHERE id = ?', [v.review_transaction_id]);
          if (t && t.status !== 'completed') patchTransaction(ctx, v.review_transaction_id, { status: 'under_review' }, 'status_change');
        }
        return { deliverable: patch(ctx, r, { status: 'under_review', review_date: ctx.today }, 'start_review') };
      }
      case 'return': {
        if (!perms.returnForCompletion) throw forbidden();
        const notes = text('review_notes');
        if (!notes) throw badRequest('ملاحظات المراجعة مطلوبة عند الإعادة للاستكمال', { field: 'review_notes' });
        const v = currentVersion(ctx, r);
        if (!v) throw conflict('لا يوجد إصدار مستلم');
        run(ctx.db, `UPDATE deliverable_versions SET review_outcome = 'returned', review_notes = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?`, [
          notes,
          ctx.user.id,
          nowIso(),
          v.id,
        ]);
        writeAudit(ctx.db, ctx.user, {
          recordType: 'deliverable_version',
          recordId: v.id,
          ref: `${r.ref} v${v.version}`,
          action: 'return',
          before: { review_outcome: v.review_outcome, review_notes: v.review_notes },
          after: { review_outcome: 'returned', review_notes: notes },
          sites: sitesOf(r),
        });
        closeReviewTx(ctx, v.review_transaction_id, 'أعيد المخرج للاستكمال');
        return { deliverable: patch(ctx, r, { status: 'returned', review_date: r.review_date ?? ctx.today }, 'return') };
      }
      case 'forward': {
        if (!perms.forwardForApproval) throw forbidden();
        const v = currentVersion(ctx, r);
        if (!v) throw conflict('لا يوجد إصدار مستلم');
        const notes = text('review_notes') || null;
        run(ctx.db, `UPDATE deliverable_versions SET review_outcome = 'accepted', review_notes = COALESCE(?, review_notes), reviewed_by = ?, reviewed_at = ? WHERE id = ?`, [
          notes,
          ctx.user.id,
          nowIso(),
          v.id,
        ]);
        writeAudit(ctx.db, ctx.user, {
          recordType: 'deliverable_version',
          recordId: v.id,
          ref: `${r.ref} v${v.version}`,
          action: 'forward_for_approval',
          after: { review_outcome: 'accepted', review_notes: notes },
          sites: sitesOf(r),
        });
        if (v.review_transaction_id) {
          const t = get<{ status: string }>(ctx.db, 'SELECT status FROM transactions WHERE id = ?', [v.review_transaction_id]);
          if (t && t.status !== 'completed')
            patchTransaction(
              ctx,
              v.review_transaction_id,
              { status: 'awaiting_reply', owner_id: r.approver_id, next_party: 'first_party', next_party_name: 'المعتمد', next_step: 'اعتماد المخرج' },
              'transfer',
            );
        }
        const updated = patch(ctx, r, { status: 'awaiting_approval', review_date: r.review_date ?? ctx.today }, 'forward_for_approval');
        enqueueDeliverableNotice(ctx, r.approver_id, 'approval', id, r.ref);
        return { deliverable: updated };
      }
      case 'approve': {
        // Server-side enforcement: only the "معتمد" role may approve (criterion #6).
        if (ctx.user.role !== 'approver' || !can(ctx.user, 'deliverable.approve')) throw forbidden('الاعتماد حصراً لدور «معتمد»');
        if (!perms.approve) throw conflict('لا يمكن اعتماد المخرج في حالته الحالية');
        const decision = text('decision');
        if (!decision) throw badRequest('يلزم تسجيل قرار الاعتماد', { field: 'decision' });
        const v = currentVersion(ctx, r);
        if (v && v.review_outcome !== 'accepted') {
          run(ctx.db, `UPDATE deliverable_versions SET review_outcome = 'accepted', reviewed_by = COALESCE(reviewed_by, ?), reviewed_at = COALESCE(reviewed_at, ?) WHERE id = ?`, [
            ctx.user.id,
            nowIso(),
            v.id,
          ]);
        }
        closeReviewTx(ctx, v?.review_transaction_id ?? null, 'اعتمد المخرج');
        return {
          deliverable: patch(ctx, r, { status: 'approved', approved_date: ctx.today, approved_by: ctx.user.id, approval_decision: decision }, 'approve'),
        };
      }
      case 'reply': {
        if (!perms.recordReply) throw forbidden();
        const reply = text('reply');
        if (!reply) throw badRequest('الحقل «النص» مطلوب', { field: 'reply' });
        const v = currentVersion(ctx, r);
        if (!v) throw conflict('لا يوجد إصدار مستلم');
        run(ctx.db, 'UPDATE deliverable_versions SET second_party_reply = ? WHERE id = ?', [reply, v.id]);
        writeAudit(ctx.db, ctx.user, {
          recordType: 'deliverable_version',
          recordId: v.id,
          ref: `${r.ref} v${v.version}`,
          action: 'reply',
          before: { second_party_reply: v.second_party_reply },
          after: { second_party_reply: reply },
          sites: sitesOf(r),
        });
        return { deliverable: getDeliverable(ctx, id) };
      }
      default:
        throw notFound();
    }
  });
}

export const DL_STAGE_KEYS = DL_STAGES;
