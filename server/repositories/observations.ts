import { DUE_SOON_DAYS, OBS_SEVERITIES, OBS_STATUSES, OBS_TYPES, type ObsStatus } from '../../shared/domain';
import { can } from '../auth/session';
import { diff, writeAudit } from '../audit/audit';
import { all, get, run, scalar, tx } from '../db/connection';
import { isValidIsoDate, nowIso } from '../lib/dates';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { Where } from '../scope/scope';
import { attachmentsFor, commentsFor, likeParam, limitClause, lit, nextRef, resolveOrgUnit, timelineFor, type Ctx, type ListQuery } from './common';
import { enqueueObservationAssignment } from '../telegram/outbox';

export interface ObservationRow {
  id: number;
  ref: string;
  type: string;
  site_id: string;
  site_name: string;
  org_unit_id: number;
  org_unit_name: string | null;
  location_detail: string | null;
  department_id: number | null;
  department_name: string | null;
  severity: string;
  description: string;
  responsible_party: string;
  follow_up_user_id: number | null;
  follow_up_name: string | null;
  due_date: string | null;
  next_step: string | null;
  corrective_action: string | null;
  second_party_reply: string | null;
  verification_result: string | null;
  status: ObsStatus;
  closed_date: string | null;
  reopen_count: number;
  created_by: number;
  created_by_name: string;
  created_date: string;
  updated_at: string;
  is_overdue: number;
  overdue_days: number | null;
  days_left: number | null;
}

const OPEN = `o.status <> 'closed'`;
const overdueExpr = (today: string) => `(${OPEN} AND o.due_date IS NOT NULL AND o.due_date < ${lit(today)})`;

function selectSql(today: string): string {
  const T = lit(today);
  return `SELECT o.*, s.name AS site_name, dp.name AS department_name, fu.name AS follow_up_name, cu.name AS created_by_name,
    (SELECT ou.name FROM org_units ou WHERE ou.id = o.org_unit_id) AS org_unit_name,
    CASE WHEN ${overdueExpr(today)} THEN 1 ELSE 0 END AS is_overdue,
    CASE WHEN ${overdueExpr(today)} THEN CAST(julianday(${T}) - julianday(o.due_date) AS INTEGER) END AS overdue_days,
    CASE WHEN ${OPEN} AND o.due_date >= ${T} THEN CAST(julianday(o.due_date) - julianday(${T}) AS INTEGER) END AS days_left
  FROM observations o JOIN sites s ON s.id = o.site_id LEFT JOIN departments dp ON dp.id = o.department_id
  LEFT JOIN users fu ON fu.id = o.follow_up_user_id JOIN users cu ON cu.id = o.created_by`;
}

export function obsKpiPredicate(kpi: string, today: string): string | null {
  switch (kpi) {
    case 'open':
      return OPEN;
    case 'overdue':
      return overdueExpr(today);
    case 'due_soon':
      return `${OPEN} AND o.due_date >= ${lit(today)} AND o.due_date <= date(${lit(today)}, '+${DUE_SOON_DAYS} days')`;
    case 'awaiting_verification':
      return `o.status = 'awaiting_verification'`;
    case 'closed':
      return `o.status = 'closed'`;
    case 'reopened':
      return `o.status = 'reopened'`;
    default:
      return null;
  }
}

function scopeWhere(ctx: Ctx, requestedSite?: string, requestedUnit?: string): Where {
  ctx.scope.assertType('observation');
  const w = new Where();
  ctx.scope.applySite(w, 'o.site_id', requestedSite);
  ctx.scope.applyUnit(w, 'o.org_unit_id', requestedUnit);
  ctx.scope.applyDept(w, 'o.department_id');
  if (ctx.scope.assignedOnly) w.add('(o.follow_up_user_id = ? OR o.created_by = ?)', ctx.user.id, ctx.user.id);
  return w;
}

export function obsWhere(ctx: Ctx, lq: ListQuery): Where {
  const w = scopeWhere(ctx, lq.site, lq.unit);
  if (lq.range) w.add('o.created_date <= ? AND (o.closed_date IS NULL OR o.closed_date >= ?)', lq.range.end, lq.range.start);
  const st = lq.status ?? lq.tab;
  if (st && st !== 'all' && (OBS_STATUSES as readonly string[]).includes(st)) w.add('o.status = ?', st);
  if (lq.type && (OBS_TYPES as readonly string[]).includes(lq.type)) w.add('o.type = ?', lq.type);
  if (lq.priority && (OBS_SEVERITIES as readonly string[]).includes(lq.priority)) w.add('o.severity = ?', lq.priority);
  if (lq.raw.severity && (OBS_SEVERITIES as readonly string[]).includes(lq.raw.severity)) w.add('o.severity = ?', lq.raw.severity);
  if (lq.owner) w.add('o.follow_up_user_id = ?', Number(lq.owner));
  if (lq.raw.overdue === '1') w.add(overdueExpr(ctx.today));
  if (lq.q) w.add(`(o.description LIKE ? ESCAPE '\\' OR o.ref LIKE ? ESCAPE '\\' OR o.location_detail LIKE ? ESCAPE '\\')`, likeParam(lq.q), likeParam(lq.q), likeParam(lq.q));
  if (lq.kpi) {
    const p = obsKpiPredicate(lq.kpi, ctx.today);
    if (p) w.add(p);
  }
  return w;
}

const SORTS: Record<string, string> = { ref: 'o.ref', due_date: 'o.due_date', severity: 'o.severity', status: 'o.status', updated_at: 'o.updated_at', type: 'o.type' };

export function listObservations(ctx: Ctx, lq: ListQuery): { total: number; rows: ObservationRow[] } {
  const w = obsWhere(ctx, lq);
  const total = scalar(ctx.db, `SELECT COUNT(*) FROM observations o ${w.sql()}`, w.params);
  const sortCol = lq.sort && Object.hasOwn(SORTS, lq.sort) ? SORTS[lq.sort] : undefined;
  const order = sortCol
    ? `${sortCol} ${lq.dir === 'desc' ? 'DESC' : 'ASC'}, o.id DESC`
    : `is_overdue DESC, (o.status = 'closed') ASC, o.due_date IS NULL, o.due_date ASC, o.id DESC`;
  const rows = all<ObservationRow>(ctx.db, `${selectSql(ctx.today)} ${w.sql()} ORDER BY ${order}${limitClause(lq)}`, w.params);
  return { total, rows };
}

export function countObservations(ctx: Ctx, lq: ListQuery): number {
  if (!ctx.scope.canType('observation')) return 0;
  const w = obsWhere(ctx, lq);
  return scalar(ctx.db, `SELECT COUNT(*) FROM observations o ${w.sql()}`, w.params);
}

export function getObservation(ctx: Ctx, id: number): ObservationRow {
  const w = scopeWhere(ctx);
  w.add('o.id = ?', id);
  const row = get<ObservationRow>(ctx.db, `${selectSql(ctx.today)} ${w.sql()}`, w.params);
  if (!row) throw notFound();
  return row;
}

export function obsPermissions(ctx: Ctx, r: ObservationRow) {
  const supervisor = can(ctx.user, 'records.assign'); // first-party supervisor
  const isFollowUp = r.follow_up_user_id === ctx.user.id;
  const update = can(ctx.user, 'records.update') && (ctx.user.role !== 'executor' || isFollowUp || r.created_by === ctx.user.id);
  return {
    assign: supervisor && ['open', 'reopened', 'assigned'].includes(r.status),
    reply: update && ['assigned', 'open', 'reopened'].includes(r.status),
    submitForVerification: update && r.status === 'replied',
    // Only the first-party supervisor verifies and closes (criterion #12).
    verify: supervisor && r.status === 'awaiting_verification',
    reopen: supervisor && r.status === 'closed',
    edit: update && r.status !== 'closed',
  };
}

export function observationDetail(ctx: Ctx, id: number) {
  const record = getObservation(ctx, id);
  const linkedTx = ctx.scope.canType('transaction')
    ? all<{ id: number; ref: string; subject: string; status: string; site_id: string }>(
        ctx.db,
        'SELECT id, ref, subject, status, site_id FROM transactions WHERE observation_id = ?',
        [id],
      ).filter((t) => ctx.scope.allowsSite(t.site_id))
    : [];
  const facts =
    ctx.scope.canType('fact') && can(ctx.user, 'facts.view')
      ? all<{ id: number; ref: string; clause: string; status: string }>(
          ctx.db,
          `SELECT f.id, f.ref, f.clause, f.status FROM facts f JOIN fact_evidence e ON e.fact_id = f.id WHERE e.record_type = 'observation' AND e.record_id = ?`,
          [id],
        )
      : [];
  return {
    record,
    linkedTransactions: linkedTx,
    facts,
    attachments: attachmentsFor(ctx.db, 'observation', [id]),
    comments: commentsFor(ctx.db, 'observation', id),
    timeline: timelineFor(ctx.db, [{ type: 'observation', ids: [id] }]),
    permissions: obsPermissions(ctx, record),
  };
}

function snapshot(r: ObservationRow): Record<string, unknown> {
  return {
    type: r.type,
    site_id: r.site_id,
    org_unit_id: r.org_unit_id,
    location_detail: r.location_detail,
    severity: r.severity,
    description: r.description,
    responsible_party: r.responsible_party,
    follow_up_user_id: r.follow_up_user_id,
    due_date: r.due_date,
    next_step: r.next_step,
    corrective_action: r.corrective_action,
    second_party_reply: r.second_party_reply,
    verification_result: r.verification_result,
    status: r.status,
    closed_date: r.closed_date,
    reopen_count: r.reopen_count,
  };
}

function patch(ctx: Ctx, before: ObservationRow, changes: Record<string, string | number | null>, action: string): ObservationRow {
  const keys = Object.keys(changes);
  run(ctx.db, `UPDATE observations SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [
    ...keys.map((k) => changes[k] ?? null),
    nowIso(),
    before.id,
  ]);
  const after = getObservation(ctx, before.id);
  const d = diff(snapshot(before), snapshot(after));
  writeAudit(ctx.db, ctx.user, { recordType: 'observation', recordId: before.id, ref: before.ref, action, before: d?.before, after: d?.after, sites: [after.site_id] });
  return after;
}

export function createObservation(ctx: Ctx, body: Record<string, unknown>): ObservationRow {
  ctx.scope.assertType('observation');
  if (!can(ctx.user, 'records.create')) throw forbidden();
  const type = String(body.type ?? '');
  if (!(OBS_TYPES as readonly string[]).includes(type)) throw badRequest('الحقل «النوع» مطلوب', { field: 'type' });
  const site = String(body.site_id ?? '');
  if (!get(ctx.db, 'SELECT id FROM sites WHERE id = ?', [site])) throw badRequest('الحقل «الموقع» مطلوب', { field: 'site_id' });
  if (!ctx.scope.allowsSite(site)) throw forbidden('الموقع خارج نطاق صلاحيتك');
  const severity = String(body.severity ?? '');
  if (!(OBS_SEVERITIES as readonly string[]).includes(severity)) throw badRequest('الحقل «الأهمية» مطلوب', { field: 'severity' });
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (!description) throw badRequest('الحقل «الوصف» مطلوب', { field: 'description' });
  const responsible = typeof body.responsible_party === 'string' ? body.responsible_party.trim() : '';
  if (!responsible) throw badRequest('الحقل «الجهة المسؤولة» مطلوب', { field: 'responsible_party' });
  const due = String(body.due_date ?? '');
  if (!isValidIsoDate(due)) throw badRequest('الحقل «الموعد المستهدف» مطلوب', { field: 'due_date' });
  const followUp = body.follow_up_user_id ? Number(body.follow_up_user_id) : ctx.user.id;
  const dept = body.department_id ? Number(body.department_id) : null;
  if (dept != null && ctx.scope.deptIds && !ctx.scope.deptIds.includes(dept)) throw forbidden('الإدارة خارج نطاق صلاحيتك');
  const unitId = resolveOrgUnit(ctx, body.org_unit_id);
  return tx(ctx.db, () => {
    const ref = nextRef(ctx.db, 'observations', 'OB', ctx.today.slice(0, 4));
    const now = nowIso();
    const { id } = run(
      ctx.db,
      `INSERT INTO observations (ref, type, site_id, location_detail, department_id, severity, description, responsible_party, follow_up_user_id, due_date,
        next_step, corrective_action, status, created_by, created_date, updated_at, org_unit_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'open', ?,?,?,?)`,
      [
        ref,
        type,
        site,
        typeof body.location_detail === 'string' ? body.location_detail.trim() || null : null,
        dept,
        severity,
        description,
        responsible,
        followUp,
        due,
        'إسناد الملاحظة للطرف الثاني لاتخاذ الإجراء التصحيحي',
        typeof body.corrective_action === 'string' ? body.corrective_action.trim() || null : null,
        ctx.user.id,
        ctx.today,
        now,
        unitId,
      ],
    );
    const row = getObservation(ctx, id);
    writeAudit(ctx.db, ctx.user, { recordType: 'observation', recordId: id, ref, action: 'create', after: snapshot(row), sites: [site] });
    // Creating with someone else as follow-up user is an assignment (the actor is never notified).
    enqueueObservationAssignment(ctx, row.follow_up_user_id, row.id, row.ref);
    return row;
  });
}

export function observationAction(ctx: Ctx, id: number, action: string, body: Record<string, unknown>): ObservationRow {
  const r = getObservation(ctx, id);
  const p = obsPermissions(ctx, r);
  const text = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '');
  return tx(ctx.db, () => {
    switch (action) {
      case 'assign': {
        if (!p.assign) throw forbidden();
        const changes: Record<string, string | number | null> = { status: 'assigned', next_step: 'رد الطرف الثاني بالإجراء التصحيحي' };
        if (text('responsible_party')) changes.responsible_party = text('responsible_party');
        if (text('corrective_action')) changes.corrective_action = text('corrective_action');
        if (body.follow_up_user_id) changes.follow_up_user_id = Number(body.follow_up_user_id);
        if (body.due_date) {
          if (!isValidIsoDate(body.due_date)) throw badRequest('تاريخ غير صالح', { field: 'due_date' });
          changes.due_date = String(body.due_date);
        }
        const updated = patch(ctx, r, changes, 'assign');
        enqueueObservationAssignment(ctx, updated.follow_up_user_id, updated.id, updated.ref);
        return updated;
      }
      case 'reply': {
        if (!p.reply) throw forbidden();
        const reply = text('reply');
        if (!reply) throw badRequest('الحقل «رد الطرف الثاني» مطلوب', { field: 'reply' });
        return patch(ctx, r, { status: 'replied', second_party_reply: reply, next_step: 'إحالة الملاحظة للتحقق الميداني' }, 'reply');
      }
      case 'submit_verification': {
        if (!p.submitForVerification) throw forbidden();
        return patch(ctx, r, { status: 'awaiting_verification', next_step: 'تحقق مشرف الطرف الأول ميدانياً' }, 'status_change');
      }
      case 'verify': {
        if (!p.verify) throw forbidden('التحقق والإغلاق لمشرف الطرف الأول فقط');
        const result = text('result');
        const passed = body.passed === true || body.passed === 'true';
        if (!result) throw badRequest('الحقل «نتيجة التحقق» مطلوب', { field: 'result' });
        if (passed) return patch(ctx, r, { status: 'closed', verification_result: result, closed_date: ctx.today, next_step: null }, 'close');
        return patch(
          ctx,
          r,
          { status: 'reopened', verification_result: result, reopen_count: r.reopen_count + 1, next_step: 'استكمال الإجراء التصحيحي بعد رفض التحقق' },
          'reopen',
        );
      }
      case 'reopen': {
        if (!p.reopen) throw r.status !== 'closed' ? conflict('الملاحظة غير مغلقة') : forbidden();
        const reason = text('reason');
        if (!reason) throw badRequest('يلزم توضيح سبب إعادة الفتح', { field: 'reason' });
        // Closure stays in the audit trail; reopening adds a new event.
        return patch(
          ctx,
          r,
          {
            status: 'reopened',
            reopen_count: r.reopen_count + 1,
            closed_date: null,
            verification_result: `أعيد الفتح: ${reason}`,
            next_step: 'إسناد الملاحظة مجدداً للطرف الثاني',
          },
          'reopen',
        );
      }
      default:
        throw notFound();
    }
  });
}

export function updateObservation(ctx: Ctx, id: number, body: Record<string, unknown>): ObservationRow {
  const r = getObservation(ctx, id);
  if (!obsPermissions(ctx, r).edit) throw forbidden();
  const changes: Record<string, string | number | null> = {};
  for (const k of ['location_detail', 'corrective_action', 'next_step', 'responsible_party', 'description'] as const) {
    if (body[k] !== undefined) changes[k] = body[k] === null ? null : String(body[k]).trim() || null;
  }
  if (changes.description === null || changes.responsible_party === null) throw badRequest('حقل مطلوب فارغ');
  if (body.severity !== undefined) {
    if (!(OBS_SEVERITIES as readonly unknown[]).includes(body.severity)) throw badRequest('قيمة غير صالحة', { field: 'severity' });
    changes.severity = body.severity as string;
  }
  if (body.due_date !== undefined) {
    if (!isValidIsoDate(body.due_date)) throw badRequest('تاريخ غير صالح', { field: 'due_date' });
    changes.due_date = String(body.due_date);
  }
  if (!Object.keys(changes).length) return r;
  return tx(ctx.db, () => patch(ctx, r, changes, 'update'));
}
