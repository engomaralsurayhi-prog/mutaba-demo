import {
  DUE_SOON_DAYS,
  NEXT_PARTIES,
  PRIORITIES,
  TX_STATUSES,
  TX_TYPES,
  type NextParty,
  type Priority,
  type TxStatus,
  type TxType,
} from '../../shared/domain';
import { can } from '../auth/session';
import { diff, writeAudit } from '../audit/audit';
import { all, get, run, scalar, tx } from '../db/connection';
import { addDays, isValidIsoDate, nowIso } from '../lib/dates';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { Where } from '../scope/scope';
import {
  attachmentsFor,
  commentsFor,
  likeParam,
  limitClause,
  lit,
  nextRef,
  resolveOrgUnit,
  timelineFor,
  toParam,
  type Ctx,
  type ListQuery,
} from './common';
import { enqueueTelegram } from '../telegram/outbox';

export interface TransactionRow {
  id: number;
  ref: string;
  subject: string;
  type: TxType;
  site_id: string;
  site_name: string;
  org_unit_id: number;
  org_unit_name: string | null;
  department_id: number | null;
  department_name: string | null;
  related_party: string | null;
  received_date: string;
  due_date: string | null;
  priority: Priority;
  owner_id: number | null;
  owner_name: string | null;
  next_party: NextParty;
  next_party_name: string | null;
  next_step: string | null;
  status: TxStatus;
  notes: string | null;
  closed_date: string | null;
  outcome: string | null;
  meeting_id: number | null;
  deliverable_id: number | null;
  observation_id: number | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  is_overdue: number;
  overdue_days: number | null;
  days_left: number | null;
}

const OPEN = `t.status <> 'completed'`;
const overdueExpr = (today: string) => `(${OPEN} AND t.due_date IS NOT NULL AND t.due_date < ${lit(today)})`;

function selectSql(today: string): string {
  const T = lit(today);
  return `SELECT t.*, s.name AS site_name, dp.name AS department_name, u.name AS owner_name, ou.name AS org_unit_name,
    CASE WHEN ${overdueExpr(today)} THEN 1 ELSE 0 END AS is_overdue,
    CASE WHEN ${overdueExpr(today)} THEN CAST(julianday(${T}) - julianday(t.due_date) AS INTEGER) END AS overdue_days,
    CASE WHEN ${OPEN} AND t.due_date >= ${T} THEN CAST(julianday(t.due_date) - julianday(${T}) AS INTEGER) END AS days_left
  FROM transactions t
  JOIN sites s ON s.id = t.site_id
  LEFT JOIN departments dp ON dp.id = t.department_id
  LEFT JOIN users u ON u.id = t.owner_id
  LEFT JOIN org_units ou ON ou.id = t.org_unit_id`;
}

/** KPI keys → SQL predicates. Shared by the dashboard counts and the drill-down list (criterion #1). */
export function txKpiPredicate(kpi: string, today: string): string | null {
  const T = lit(today);
  switch (kpi) {
    case 'open':
      return OPEN;
    case 'completed':
      return `t.status = 'completed'`;
    case 'overdue':
      return overdueExpr(today);
    case 'new':
      return `t.status = 'new'`;
    case 'in_progress':
      return `t.status IN ('under_review','assigned')`;
    case 'awaiting':
      return `t.status = 'awaiting_reply'`;
    case 'due_soon':
      return `${OPEN} AND t.due_date >= ${T} AND t.due_date <= date(${T}, '+${DUE_SOON_DAYS} days')`;
    case 'fp_tasks':
      return `${OPEN} AND t.next_party = 'first_party' AND t.type NOT IN ('decision','meeting')`;
    case 'fp_decisions':
      return `${OPEN} AND t.next_party = 'first_party' AND t.type = 'decision'`;
    case 'fp_open':
      // Open records whose next action belongs to the first party (used with owner = me for "بانتظار إجرائي").
      return `${OPEN} AND t.next_party = 'first_party'`;
    case 'waiting_second':
      return `${OPEN} AND t.next_party = 'second_party'`;
    default:
      return null;
  }
}

/** Scope + filters shared by list and count. */
export function txWhere(ctx: Ctx, lq: ListQuery): Where {
  const { scope } = ctx;
  scope.assertType('transaction');
  const w = new Where();
  scope.applySite(w, 't.site_id', lq.site);
  scope.applyUnit(w, 't.org_unit_id', lq.unit);
  scope.applyDept(w, 't.department_id');
  if (scope.assignedOnly) w.add('(t.owner_id = ? OR t.created_by = ?)', ctx.user.id, ctx.user.id);

  if (lq.range) {
    // Records active during the period: received before its end and not closed before its start.
    w.add(`t.received_date <= ? AND (t.closed_date IS NULL OR t.closed_date >= ?)`, lq.range.end, lq.range.start);
  }
  const type = lq.type ?? lq.tab;
  if (type && type !== 'all') {
    if ((TX_TYPES as readonly string[]).includes(type)) w.add('t.type = ?', type);
  }
  if (lq.status && (TX_STATUSES as readonly string[]).includes(lq.status)) w.add('t.status = ?', lq.status);
  if (lq.priority && (PRIORITIES as readonly string[]).includes(lq.priority)) w.add('t.priority = ?', lq.priority);
  if (lq.owner) w.add('t.owner_id = ?', Number(lq.owner));
  const dept = lq.raw.department;
  if (dept) w.add('t.department_id = ?', Number(dept));
  if (lq.raw.overdue === '1') w.add(overdueExpr(ctx.today));
  if (lq.raw.deliverable) w.add('t.deliverable_id = ?', Number(lq.raw.deliverable));
  if (lq.raw.observation) w.add('t.observation_id = ?', Number(lq.raw.observation));
  if (lq.raw.meeting) w.add('t.meeting_id = ?', Number(lq.raw.meeting));
  if (lq.q) w.add(`(t.subject LIKE ? ESCAPE '\\' OR t.ref LIKE ? ESCAPE '\\' OR t.related_party LIKE ? ESCAPE '\\')`, likeParam(lq.q), likeParam(lq.q), likeParam(lq.q));
  if (lq.kpi) {
    const p = txKpiPredicate(lq.kpi, ctx.today);
    if (p) w.add(p);
  }
  return w;
}

const SORTS: Record<string, string> = {
  ref: 't.ref',
  subject: 't.subject',
  due_date: 't.due_date',
  status: 't.status',
  received_date: 't.received_date',
  updated_at: 't.updated_at',
  type: 't.type',
};

export function listTransactions(ctx: Ctx, lq: ListQuery): { total: number; rows: TransactionRow[] } {
  const w = txWhere(ctx, lq);
  const total = scalar(ctx.db, `SELECT COUNT(*) FROM transactions t ${w.sql()}`, w.params);
  const sortCol = lq.sort && Object.hasOwn(SORTS, lq.sort) ? SORTS[lq.sort] : undefined;
  const order = sortCol
    ? `${sortCol} ${lq.dir === 'desc' ? 'DESC' : 'ASC'}, t.id DESC`
    : `is_overdue DESC, (t.status = 'completed') ASC, t.due_date IS NULL, t.due_date ASC, t.id DESC`;
  const rows = all<TransactionRow>(ctx.db, `${selectSql(ctx.today)} ${w.sql()} ORDER BY ${order}${limitClause(lq)}`, w.params);
  return { total, rows };
}

export function countTransactions(ctx: Ctx, lq: ListQuery): number {
  if (!ctx.scope.canType('transaction')) return 0;
  const w = txWhere(ctx, lq);
  return scalar(ctx.db, `SELECT COUNT(*) FROM transactions t ${w.sql()}`, w.params);
}

/** Scoped by-id fetch. Returns 404 for out-of-scope records so existence is not leaked. */
export function getTransaction(ctx: Ctx, id: number): TransactionRow {
  ctx.scope.assertType('transaction');
  const w = new Where();
  w.add('t.id = ?', id);
  ctx.scope.applySite(w, 't.site_id');
  ctx.scope.applyUnit(w, 't.org_unit_id');
  ctx.scope.applyDept(w, 't.department_id');
  if (ctx.scope.assignedOnly) w.add('(t.owner_id = ? OR t.created_by = ?)', ctx.user.id, ctx.user.id);
  const row = get<TransactionRow>(ctx.db, `${selectSql(ctx.today)} ${w.sql()}`, w.params);
  if (!row) throw notFound();
  return row;
}

function tryGet<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

export interface DecisionRow {
  id: number;
  meeting_id: number;
  text: string;
  task_id: number | null;
  task_ref: string | null;
  task_status: string | null;
  task_owner_name: string | null;
  task_due_date: string | null;
  created_at: string;
}

export function transactionDetail(ctx: Ctx, id: number) {
  const row = getTransaction(ctx, id);
  const decisions =
    row.type === 'meeting'
      ? all<DecisionRow>(
          ctx.db,
          `SELECT d.*, t.ref AS task_ref, t.status AS task_status, u.name AS task_owner_name, t.due_date AS task_due_date
           FROM meeting_decisions d LEFT JOIN transactions t ON t.id = d.task_id LEFT JOIN users u ON u.id = t.owner_id
           WHERE d.meeting_id = ? ORDER BY d.id`,
          [id],
        )
      : [];
  const linked: { kind: string; id: number; ref: string; title: string; status: string }[] = [];
  if (row.meeting_id) {
    const m = tryGet(() => getTransaction(ctx, row.meeting_id!));
    if (m) linked.push({ kind: 'transaction', id: m.id, ref: m.ref, title: m.subject, status: m.status });
  }
  const children = all<{ id: number }>(ctx.db, 'SELECT id FROM transactions WHERE meeting_id = ?', [id]);
  for (const c of children) {
    const t = tryGet(() => getTransaction(ctx, c.id));
    if (t) linked.push({ kind: 'transaction', id: t.id, ref: t.ref, title: t.subject, status: t.status });
  }
  if (row.deliverable_id && ctx.scope.canType('deliverable')) {
    const d = get<{ id: number; ref: string; name: string; status: string }>(ctx.db, 'SELECT id, ref, name, status FROM deliverables WHERE id = ?', [row.deliverable_id]);
    if (d) linked.push({ kind: 'deliverable', id: d.id, ref: d.ref, title: d.name, status: d.status });
  }
  if (row.observation_id && ctx.scope.canType('observation')) {
    const o = get<{ id: number; ref: string; description: string; status: string; site_id: string }>(
      ctx.db,
      'SELECT id, ref, description, status, site_id FROM observations WHERE id = ?',
      [row.observation_id],
    );
    if (o && ctx.scope.allowsSite(o.site_id)) linked.push({ kind: 'observation', id: o.id, ref: o.ref, title: o.description, status: o.status });
  }
  return {
    record: row,
    decisions,
    linked,
    attachments: attachmentsFor(ctx.db, 'transaction', [id]),
    comments: commentsFor(ctx.db, 'transaction', id),
    timeline: timelineFor(ctx.db, [
      { type: 'transaction', ids: [id] },
      { type: 'meeting_decision', ids: decisions.map((d) => d.id) },
    ]),
    permissions: txPermissions(ctx, row),
  };
}

export function txPermissions(ctx: Ctx, row: TransactionRow) {
  const isOwner = row.owner_id === ctx.user.id;
  const open = row.status !== 'completed';
  const canUpdate = can(ctx.user, 'records.update') && (ctx.user.role !== 'executor' || isOwner);
  return {
    assign: open && can(ctx.user, 'records.assign'),
    transfer: open && can(ctx.user, 'records.assign'),
    updateStatus: open && canUpdate,
    reply: open && canUpdate,
    close: open && canUpdate,
    edit: open && canUpdate,
    addDecision: row.type === 'meeting' && can(ctx.user, 'records.create'),
    convertDecision: row.type === 'meeting' && can(ctx.user, 'records.create'),
  };
}

function assertUser(ctx: Ctx, id: number | null): void {
  if (id == null) return;
  const u = get<{ id: number }>(ctx.db, 'SELECT id FROM users WHERE id = ? AND active = 1', [id]);
  if (!u) throw badRequest('المستخدم المحدد غير موجود', { field: 'owner_id' });
}

function assertSiteInScope(ctx: Ctx, siteId: string): void {
  const s = get<{ id: string }>(ctx.db, 'SELECT id FROM sites WHERE id = ?', [siteId]);
  if (!s) throw badRequest('الموقع غير موجود', { field: 'site_id' });
  if (!ctx.scope.allowsSite(siteId)) throw forbidden('الموقع خارج نطاق صلاحيتك');
}

export interface TxInput {
  subject: string;
  type: TxType;
  site_id: string;
  department_id?: number | null;
  related_party?: string | null;
  received_date?: string | null;
  due_date?: string | null;
  priority?: Priority;
  owner_id?: number | null;
  next_party?: NextParty;
  next_party_name?: string | null;
  next_step?: string | null;
  notes?: string | null;
  meeting_id?: number | null;
  deliverable_id?: number | null;
  observation_id?: number | null;
  status?: TxStatus;
  /** Owning org unit; defaults to the creator's unit (see resolveOrgUnit). */
  org_unit_id?: number | null;
}

/** Internal create — also used by deliverable receipt and decision conversion. Caller checks permissions. */
export function insertTransaction(ctx: Ctx, input: TxInput, auditAction = 'create'): TransactionRow {
  if (!input.subject?.trim()) throw badRequest('الحقل «الموضوع» مطلوب', { field: 'subject' });
  if (!(TX_TYPES as readonly string[]).includes(input.type)) throw badRequest('نوع المعاملة غير صالح', { field: 'type' });
  assertSiteInScope(ctx, input.site_id);
  const unitId = resolveOrgUnit(ctx, input.org_unit_id);
  if (input.due_date && !isValidIsoDate(input.due_date)) throw badRequest('تاريخ غير صالح', { field: 'due_date' });
  if (input.received_date && !isValidIsoDate(input.received_date)) throw badRequest('تاريخ غير صالح', { field: 'received_date' });
  if (input.next_party && !(NEXT_PARTIES as readonly string[]).includes(input.next_party)) throw badRequest('قيمة غير صالحة', { field: 'next_party' });
  assertUser(ctx, input.owner_id ?? null);
  if (input.department_id != null) {
    const ok = ctx.scope.deptIds === null || ctx.scope.deptIds.includes(input.department_id);
    if (!ok) throw forbidden('الإدارة خارج نطاق صلاحيتك');
  }
  const now = nowIso();
  const ref = nextRef(ctx.db, 'transactions', 'TR', ctx.today.slice(0, 4));
  const status: TxStatus = input.status ?? (input.owner_id ? 'assigned' : 'new');
  const { id } = run(
    ctx.db,
    `INSERT INTO transactions (ref, subject, type, site_id, department_id, related_party, received_date, due_date, priority, owner_id,
      next_party, next_party_name, next_step, status, notes, meeting_id, deliverable_id, observation_id, created_by, created_at, updated_at, org_unit_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      ref,
      input.subject.trim(),
      input.type,
      input.site_id,
      input.department_id ?? null,
      input.related_party ?? null,
      input.received_date ?? ctx.today,
      input.due_date ?? null,
      input.priority ?? 'medium',
      input.owner_id ?? null,
      input.next_party ?? 'first_party',
      input.next_party_name ?? null,
      input.next_step ?? (input.owner_id ? 'المتابعة مع المسؤول' : null),
      status,
      input.notes ?? null,
      input.meeting_id ?? null,
      input.deliverable_id ?? null,
      input.observation_id ?? null,
      ctx.user.id,
      now,
      now,
      unitId,
    ],
  );
  const created = get<TransactionRow>(ctx.db, `${selectSql(ctx.today)} WHERE t.id = ?`, [id])!;
  writeAudit(ctx.db, ctx.user, {
    recordType: 'transaction',
    recordId: id,
    ref,
    action: auditAction,
    after: auditSnapshot(created),
    sites: [created.site_id],
  });
  // A deliverable's review transaction is announced by the deliverable notice itself (no duplicate message).
  if (created.owner_id != null && created.deliverable_id == null) enqueueTelegram(ctx, created.owner_id, 'assign', created);
  return created;
}

function auditSnapshot(r: TransactionRow): Record<string, unknown> {
  return {
    subject: r.subject,
    type: r.type,
    site_id: r.site_id,
    org_unit_id: r.org_unit_id,
    department_id: r.department_id,
    related_party: r.related_party,
    received_date: r.received_date,
    due_date: r.due_date,
    priority: r.priority,
    owner_id: r.owner_id,
    next_party: r.next_party,
    next_party_name: r.next_party_name,
    next_step: r.next_step,
    status: r.status,
    closed_date: r.closed_date,
    outcome: r.outcome,
    meeting_id: r.meeting_id,
    deliverable_id: r.deliverable_id,
    observation_id: r.observation_id,
  };
}

export function createTransaction(ctx: Ctx, input: TxInput): TransactionRow {
  if (!can(ctx.user, 'records.create')) throw forbidden();
  if (input.meeting_id) getTransaction(ctx, input.meeting_id);
  return tx(ctx.db, () => insertTransaction(ctx, input));
}

/** Applies a field update with audit. Internal helper — callers enforce permissions. */
/** Internal: callers must already have performed the scoped fetch (getTransaction) or be a system workflow. */
export function patchTransaction(ctx: Ctx, id: number, changes: Record<string, unknown>, action: string): TransactionRow {
  const before = get<TransactionRow>(ctx.db, `${selectSql(ctx.today)} WHERE t.id = ?`, [id]);
  if (!before) throw notFound();
  const keys = Object.keys(changes);
  if (!keys.length) return before;
  const allowed = new Set([
    'subject',
    'department_id',
    'related_party',
    'due_date',
    'priority',
    'owner_id',
    'next_party',
    'next_party_name',
    'next_step',
    'status',
    'notes',
    'closed_date',
    'outcome',
    'org_unit_id',
  ]);
  for (const k of keys) if (!allowed.has(k)) throw badRequest(`لا يمكن تعديل الحقل ${k}`);
  const sets = keys.map((k) => `${k} = ?`).join(', ');
  run(ctx.db, `UPDATE transactions SET ${sets}, updated_at = ? WHERE id = ?`, [...keys.map((k) => toParam(changes[k])), nowIso(), id]);
  const after = get<TransactionRow>(ctx.db, `${selectSql(ctx.today)} WHERE t.id = ?`, [id])!;
  const d = diff(auditSnapshot(before), auditSnapshot(after));
  if (d) writeAudit(ctx.db, ctx.user, { recordType: 'transaction', recordId: id, ref: after.ref, action, before: d.before, after: d.after, sites: [after.site_id] });
  return after;
}

function requireTxPerm(ctx: Ctx, row: TransactionRow, key: keyof ReturnType<typeof txPermissions>): void {
  if (!txPermissions(ctx, row)[key]) throw forbidden();
}

export function updateTransaction(ctx: Ctx, id: number, body: Record<string, unknown>): TransactionRow {
  const row = getTransaction(ctx, id);
  requireTxPerm(ctx, row, 'edit');
  const changes: Record<string, unknown> = {};
  if (body.subject !== undefined) {
    if (typeof body.subject !== 'string' || !body.subject.trim()) throw badRequest('الحقل «الموضوع» مطلوب', { field: 'subject' });
    changes.subject = body.subject.trim();
  }
  if (body.due_date !== undefined) {
    if (body.due_date !== null && !isValidIsoDate(body.due_date)) throw badRequest('تاريخ غير صالح', { field: 'due_date' });
    changes.due_date = body.due_date;
  }
  if (body.priority !== undefined) {
    if (!(PRIORITIES as readonly unknown[]).includes(body.priority)) throw badRequest('أولوية غير صالحة', { field: 'priority' });
    changes.priority = body.priority;
  }
  for (const k of ['next_step', 'related_party', 'notes', 'next_party_name'] as const) {
    if (body[k] !== undefined) changes[k] = body[k] === null ? null : String(body[k]).trim() || null;
  }
  if (body.next_party !== undefined) {
    if (!(NEXT_PARTIES as readonly unknown[]).includes(body.next_party)) throw badRequest('قيمة غير صالحة', { field: 'next_party' });
    changes.next_party = body.next_party;
  }
  if (body.org_unit_id !== undefined && Number(body.org_unit_id) !== row.org_unit_id) changes.org_unit_id = resolveOrgUnit(ctx, body.org_unit_id);
  return tx(ctx.db, () => patchTransaction(ctx, id, changes, 'update'));
}

export function transactionAction(ctx: Ctx, id: number, action: string, body: Record<string, unknown>): TransactionRow {
  const row = getTransaction(ctx, id);
  return tx(ctx.db, () => {
    switch (action) {
      case 'assign':
      case 'transfer': {
        requireTxPerm(ctx, row, 'assign');
        const ownerId = Number(body.owner_id);
        if (!Number.isInteger(ownerId)) throw badRequest('الحقل «المسؤول» مطلوب', { field: 'owner_id' });
        assertUser(ctx, ownerId);
        const changes: Record<string, unknown> = { owner_id: ownerId, status: 'assigned' };
        if (body.due_date !== undefined && body.due_date !== null && body.due_date !== '') {
          if (!isValidIsoDate(body.due_date)) throw badRequest('تاريخ غير صالح', { field: 'due_date' });
          changes.due_date = body.due_date;
        }
        if (typeof body.next_step === 'string' && body.next_step.trim()) changes.next_step = body.next_step.trim();
        if (body.next_party && (NEXT_PARTIES as readonly unknown[]).includes(body.next_party)) changes.next_party = body.next_party;
        if (typeof body.next_party_name === 'string') changes.next_party_name = body.next_party_name.trim() || null;
        if (typeof body.note === 'string' && body.note.trim()) addComment(ctx, 'transaction', id, body.note.trim(), 'note', [row.site_id]);
        const updated = patchTransaction(ctx, id, changes, action);
        if (updated.owner_id != null && updated.owner_id !== row.owner_id) enqueueTelegram(ctx, updated.owner_id, 'assign', updated);
        return updated;
      }
      case 'status': {
        requireTxPerm(ctx, row, 'updateStatus');
        const status = body.status;
        if (!(TX_STATUSES as readonly unknown[]).includes(status) || status === 'completed') {
          throw badRequest('حالة غير صالحة — استخدم «إغلاق» لإكمال المعاملة', { field: 'status' });
        }
        const changes: Record<string, unknown> = { status };
        if (typeof body.next_step === 'string' && body.next_step.trim()) changes.next_step = body.next_step.trim();
        if (body.next_party && (NEXT_PARTIES as readonly unknown[]).includes(body.next_party)) changes.next_party = body.next_party;
        if (typeof body.next_party_name === 'string') changes.next_party_name = body.next_party_name.trim() || null;
        return patchTransaction(ctx, id, changes, 'status_change');
      }
      case 'reply': {
        requireTxPerm(ctx, row, 'reply');
        const text = typeof body.body === 'string' ? body.body.trim() : '';
        if (!text) throw badRequest('الحقل «النص» مطلوب', { field: 'body' });
        addComment(ctx, 'transaction', id, text, 'reply', [row.site_id]);
        // Creator and current (pre-reply) owner; enqueue skips the actor.
        enqueueTelegram(ctx, row.created_by, 'reply', row);
        if (row.owner_id !== row.created_by) enqueueTelegram(ctx, row.owner_id, 'reply', row);
        const changes: Record<string, unknown> = {};
        if (typeof body.next_step === 'string' && body.next_step.trim()) changes.next_step = body.next_step.trim();
        if (body.status && body.status !== row.status) {
          if (!(TX_STATUSES as readonly unknown[]).includes(body.status) || body.status === 'completed') throw badRequest('حالة غير صالحة', { field: 'status' });
          changes.status = body.status;
        }
        if (body.next_party && (NEXT_PARTIES as readonly unknown[]).includes(body.next_party)) changes.next_party = body.next_party;
        return patchTransaction(ctx, id, changes, 'reply');
      }
      case 'close': {
        requireTxPerm(ctx, row, 'close');
        const outcome = typeof body.outcome === 'string' ? body.outcome.trim() : '';
        if (!outcome) throw badRequest('يلزم إدخال نتيجة المعالجة', { field: 'outcome' });
        const updated = patchTransaction(ctx, id, { status: 'completed', closed_date: ctx.today, outcome, next_step: null }, 'close');
        enqueueTelegram(ctx, row.created_by, 'reply', updated);
        return updated;
      }
      default:
        throw notFound();
    }
  });
}

export function addComment(ctx: Ctx, recordType: string, recordId: number, body: string, kind: string, sites: string[]): number {
  const { id } = run(ctx.db, 'INSERT INTO comments (record_type, record_id, kind, body, author_id, created_at) VALUES (?,?,?,?,?,?)', [
    recordType,
    recordId,
    kind,
    body,
    ctx.user.id,
    nowIso(),
  ]);
  writeAudit(ctx.db, ctx.user, {
    recordType,
    recordId,
    action: kind === 'reply' ? 'reply' : 'create',
    after: { [kind === 'reply' ? 'رد' : 'ملاحظة']: body },
    sites,
    source: 'comment',
  });
  return id;
}

export function addDecision(ctx: Ctx, meetingId: number, text: string): DecisionRow[] {
  const m = getTransaction(ctx, meetingId);
  if (m.type !== 'meeting') throw badRequest('القرارات تضاف إلى اجتماع فقط');
  if (!can(ctx.user, 'records.create')) throw forbidden();
  if (!text.trim()) throw badRequest('الحقل «النص» مطلوب', { field: 'text' });
  return tx(ctx.db, () => {
    const { id } = run(ctx.db, 'INSERT INTO meeting_decisions (meeting_id, text, created_at) VALUES (?,?,?)', [meetingId, text.trim(), nowIso()]);
    writeAudit(ctx.db, ctx.user, { recordType: 'meeting_decision', recordId: id, ref: m.ref, action: 'create', after: { text: text.trim(), meeting: m.ref }, sites: [m.site_id] });
    return transactionDetail(ctx, meetingId).decisions;
  });
}

/** Converts a meeting decision to a task with owner + due date (criterion #11). */
export function convertDecision(ctx: Ctx, meetingId: number, decisionId: number, body: Record<string, unknown>): TransactionRow {
  const m = getTransaction(ctx, meetingId);
  if (!can(ctx.user, 'records.create')) throw forbidden();
  const d = get<{ id: number; text: string; task_id: number | null }>(ctx.db, 'SELECT * FROM meeting_decisions WHERE id = ? AND meeting_id = ?', [decisionId, meetingId]);
  if (!d) throw notFound();
  if (d.task_id) throw conflict('تم تحويل هذا القرار إلى مهمة مسبقاً');
  const ownerId = Number(body.owner_id);
  if (!Number.isInteger(ownerId) || ownerId <= 0) throw badRequest('الحقل «المسؤول» مطلوب', { field: 'owner_id' });
  if (!isValidIsoDate(body.due_date)) throw badRequest('الحقل «الموعد المستهدف» مطلوب', { field: 'due_date' });
  return tx(ctx.db, () => {
    const task = insertTransaction(
      ctx,
      {
        subject: typeof body.subject === 'string' && body.subject.trim() ? body.subject.trim() : d.text,
        type: 'task',
        site_id: m.site_id,
        org_unit_id: m.org_unit_id,
        department_id: m.department_id,
        due_date: body.due_date as string,
        owner_id: ownerId,
        priority: (PRIORITIES as readonly unknown[]).includes(body.priority) ? (body.priority as Priority) : 'medium',
        next_party: 'first_party',
        next_step: typeof body.next_step === 'string' && body.next_step.trim() ? body.next_step.trim() : 'تنفيذ قرار الاجتماع',
        meeting_id: meetingId,
        status: 'assigned',
      },
      'convert_to_task',
    );
    run(ctx.db, 'UPDATE meeting_decisions SET task_id = ? WHERE id = ?', [task.id, decisionId]);
    writeAudit(ctx.db, ctx.user, {
      recordType: 'meeting_decision',
      recordId: decisionId,
      ref: m.ref,
      action: 'convert_to_task',
      before: { task: null },
      after: { task: task.ref },
      sites: [m.site_id],
    });
    return task;
  });
}

/** Utility for seed/tests: default due for a review task created on receipt. */
export function reviewDueDate(today: string, approvalDue: string | null): string {
  const week = addDays(today, 7);
  if (!approvalDue) return week;
  return approvalDue < week ? (approvalDue < today ? today : approvalDue) : week;
}
