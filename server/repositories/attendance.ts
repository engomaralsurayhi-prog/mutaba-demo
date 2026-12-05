import {
  ABSENCE_REVIEW,
  ATT_STATUSES,
  ATT_STATUS_LABELS,
  EMPLOYERS,
  EMP_APPROVAL,
  JUST_TYPES,
  REPLACEMENT_DAYS,
  type AttStatus,
} from '../../shared/domain';
import { can } from '../auth/session';
import { diff, writeAudit } from '../audit/audit';
import { all, get, run, scalar, tx } from '../db/connection';
import { parseCsv } from '../lib/csv';
import { addDays, isValidIsoDate, nowIso } from '../lib/dates';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { Where } from '../scope/scope';
import { attachmentsFor, likeParam, limitClause, lit, timelineFor, type Ctx, type ListQuery } from './common';

/* ───────────────────────── scope helpers ───────────────────────── */

/**
 * Attendance records belong to the unit of their position (the staffing plan line).
 * `posCol` is the position id column of the row being filtered.
 */
function attScope(ctx: Ctx, w: Where, siteCol: string, requested?: string, posCol = 'e.position_id', requestedUnit?: string): void {
  ctx.scope.assertType('attendance');
  // Executors only see records assigned to them; attendance is never assigned → nothing visible.
  if (ctx.scope.assignedOnly) w.add('0');
  ctx.scope.applySite(w, siteCol, requested);
  const unitExpr = posCol === 'p.id' ? 'p.org_unit_id' : `(SELECT pu.org_unit_id FROM positions pu WHERE pu.id = ${posCol})`;
  ctx.scope.applyUnit(w, unitExpr, requestedUnit);
}

/* ───────────────────────── attendance records ───────────────────────── */

export interface AttendanceRow {
  id: number;
  employee_id: number;
  employee_name: string;
  employee_code: string;
  position_title: string;
  site_id: string | null;
  site_name: string | null;
  date: string;
  status: AttStatus;
  check_in: string | null;
  check_out: string | null;
  source: 'import' | 'manual';
  entered_by: number;
  entered_by_name: string;
  import_batch_id: number | null;
  import_filename: string | null;
  review_status: 'pending' | 'justified' | 'unjustified' | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  justification_id: number | null;
  justification_status: string | null;
  justification_type: string | null;
}

const ATT_SELECT = `SELECT a.*, e.name AS employee_name, e.code AS employee_code, p.title AS position_title, e.site_id, s.name AS site_name,
    u.name AS entered_by_name, rv.name AS reviewed_by_name, b.filename AS import_filename,
    (SELECT j.id FROM justifications j WHERE j.employee_id = a.employee_id AND a.date BETWEEN j.from_date AND j.to_date ORDER BY j.id DESC LIMIT 1) AS justification_id,
    (SELECT j.status FROM justifications j WHERE j.employee_id = a.employee_id AND a.date BETWEEN j.from_date AND j.to_date ORDER BY j.id DESC LIMIT 1) AS justification_status,
    (SELECT j.type FROM justifications j WHERE j.employee_id = a.employee_id AND a.date BETWEEN j.from_date AND j.to_date ORDER BY j.id DESC LIMIT 1) AS justification_type
  FROM attendance a
  JOIN employees e ON e.id = a.employee_id
  JOIN positions p ON p.id = e.position_id
  LEFT JOIN sites s ON s.id = e.site_id
  JOIN users u ON u.id = a.entered_by
  LEFT JOIN users rv ON rv.id = a.reviewed_by
  LEFT JOIN import_batches b ON b.id = a.import_batch_id`;

export function attKpiPredicate(kpi: string, today: string): string | null {
  const T = lit(today);
  switch (kpi) {
    case 'today_present':
      return `a.date = ${T} AND a.status IN ('present','late','early_leave')`;
    case 'today_absent':
      return `a.date = ${T} AND a.status = 'absent'`;
    case 'today_all':
      return `a.date = ${T}`;
    case 'pending_review':
      return `a.status = 'absent' AND a.review_status = 'pending'`;
    case 'unjustified':
      return `a.status = 'absent' AND a.review_status = 'unjustified'`;
    default:
      return null;
  }
}

export function attWhere(ctx: Ctx, lq: ListQuery): Where {
  const w = new Where();
  attScope(ctx, w, 'e.site_id', lq.site, 'e.position_id', lq.unit);
  const kpiIsToday = lq.kpi?.startsWith('today_');
  if (lq.raw.date && isValidIsoDate(lq.raw.date)) w.add('a.date = ?', lq.raw.date);
  else if (lq.range && !kpiIsToday) w.add('a.date BETWEEN ? AND ?', lq.range.start, lq.range.end);
  if (lq.status && (ATT_STATUSES as readonly string[]).includes(lq.status)) w.add('a.status = ?', lq.status);
  if (lq.raw.review && (ABSENCE_REVIEW as readonly string[]).includes(lq.raw.review)) w.add('a.review_status = ?', lq.raw.review);
  if (lq.raw.source === 'import' || lq.raw.source === 'manual') w.add('a.source = ?', lq.raw.source);
  if (lq.raw.employee) w.add('a.employee_id = ?', Number(lq.raw.employee));
  if (lq.q) w.add(`(e.name LIKE ? ESCAPE '\\' OR e.code LIKE ? ESCAPE '\\')`, likeParam(lq.q), likeParam(lq.q));
  if (lq.kpi) {
    const p = attKpiPredicate(lq.kpi, ctx.today);
    if (p) w.add(p);
  }
  return w;
}

const ATT_FROM = `FROM attendance a JOIN employees e ON e.id = a.employee_id`;

export function listAttendance(ctx: Ctx, lq: ListQuery): { total: number; rows: AttendanceRow[] } {
  const w = attWhere(ctx, lq);
  const total = scalar(ctx.db, `SELECT COUNT(*) ${ATT_FROM} ${w.sql()}`, w.params);
  const sorts: Record<string, string> = { date: 'a.date', employee: 'e.name', status: 'a.status', source: 'a.source' };
  const sortCol = lq.sort && Object.hasOwn(sorts, lq.sort) ? sorts[lq.sort] : undefined;
  const order = sortCol ? `${sortCol} ${lq.dir === 'desc' ? 'DESC' : 'ASC'}, a.id DESC` : 'a.date DESC, e.name ASC';
  const rows = all<AttendanceRow>(ctx.db, `${ATT_SELECT} ${w.sql()} ORDER BY ${order}${limitClause(lq)}`, w.params);
  return { total, rows };
}

export function countAttendance(ctx: Ctx, lq: ListQuery): number {
  if (!ctx.scope.canType('attendance')) return 0;
  const w = attWhere(ctx, lq);
  return scalar(ctx.db, `SELECT COUNT(*) ${ATT_FROM} ${w.sql()}`, w.params);
}

export function getAttendance(ctx: Ctx, id: number): AttendanceRow {
  const w = new Where();
  attScope(ctx, w, 'e.site_id');
  w.add('a.id = ?', id);
  const row = get<AttendanceRow>(ctx.db, `${ATT_SELECT} ${w.sql()}`, w.params);
  if (!row) throw notFound();
  return row;
}

export function attendanceDetail(ctx: Ctx, id: number) {
  const record = getAttendance(ctx, id);
  return {
    record,
    timeline: timelineFor(ctx.db, [{ type: 'attendance', ids: [id] }]),
    permissions: {
      review: can(ctx.user, 'justification.review') && record.status === 'absent' && record.review_status === 'pending',
    },
  };
}

function employeeInScope(ctx: Ctx, employeeId: number): EmployeeRow {
  return getEmployee(ctx, employeeId);
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function createAttendance(ctx: Ctx, body: Record<string, unknown>): AttendanceRow {
  if (!can(ctx.user, 'attendance.manage')) throw forbidden();
  const employeeId = Number(body.employee_id);
  if (!Number.isInteger(employeeId)) throw badRequest('الحقل «الموظف» مطلوب', { field: 'employee_id' });
  const emp = employeeInScope(ctx, employeeId);
  const date = String(body.date ?? '');
  if (!isValidIsoDate(date)) throw badRequest('تاريخ غير صالح', { field: 'date' });
  if (date > ctx.today) throw badRequest('لا يمكن إدخال حضور لتاريخ مستقبلي', { field: 'date' });
  const status = String(body.status ?? '');
  if (!(ATT_STATUSES as readonly string[]).includes(status)) throw badRequest('الحالة غير صالحة', { field: 'status' });
  const checkIn = body.check_in ? String(body.check_in) : null;
  const checkOut = body.check_out ? String(body.check_out) : null;
  if (checkIn && !TIME_RE.test(checkIn)) throw badRequest('وقت غير صالح (HH:mm)', { field: 'check_in' });
  if (checkOut && !TIME_RE.test(checkOut)) throw badRequest('وقت غير صالح (HH:mm)', { field: 'check_out' });
  if (get(ctx.db, 'SELECT id FROM attendance WHERE employee_id = ? AND date = ?', [employeeId, date])) {
    throw conflict('يوجد سجل حضور لهذا الموظف في هذا التاريخ');
  }
  return tx(ctx.db, () => {
    const { id } = run(
      ctx.db,
      `INSERT INTO attendance (employee_id, date, status, check_in, check_out, source, entered_by, review_status, created_at)
       VALUES (?,?,?,?,?, 'manual', ?, ?, ?)`,
      [employeeId, date, status, status === 'absent' ? null : checkIn, status === 'absent' ? null : checkOut, ctx.user.id, status === 'absent' ? 'pending' : null, nowIso()],
    );
    writeAudit(ctx.db, ctx.user, {
      recordType: 'attendance',
      recordId: id,
      ref: `${emp.code} ${date}`,
      action: 'create',
      after: { employee: emp.name, date, status, check_in: checkIn, check_out: checkOut, source: 'manual', entered_by: ctx.user.name },
      sites: [emp.site_id],
      source: 'manual',
    });
    return getAttendance(ctx, id);
  });
}

/** Authorized review of a raw absence. Absence is never auto-classified (criterion #9). */
export function reviewAbsence(ctx: Ctx, id: number, body: Record<string, unknown>): AttendanceRow {
  if (!can(ctx.user, 'justification.review')) throw forbidden();
  const rec = getAttendance(ctx, id);
  if (rec.status !== 'absent') throw badRequest('المراجعة تخص سجلات الغياب فقط');
  if (rec.review_status !== 'pending') throw conflict('تمت مراجعة هذا السجل مسبقاً');
  const decision = String(body.decision ?? '');
  if (decision !== 'justified' && decision !== 'unjustified') throw badRequest('القرار غير صالح', { field: 'decision' });
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (decision === 'unjustified' && !note) throw badRequest('يلزم توضيح سبب التصنيف كغياب غير مبرر', { field: 'note' });
  return tx(ctx.db, () => {
    run(ctx.db, 'UPDATE attendance SET review_status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?', [decision, ctx.user.id, nowIso(), note || null, id]);
    writeAudit(ctx.db, ctx.user, {
      recordType: 'attendance',
      recordId: id,
      ref: `${rec.employee_code} ${rec.date}`,
      action: 'review',
      before: { review_status: rec.review_status },
      after: { review_status: decision, review_note: note || null },
      sites: [rec.site_id],
    });
    return getAttendance(ctx, id);
  });
}

/** Attendance calendar grid: rows = employees, columns = dates. */
export function attendanceGrid(ctx: Ctx, site: string | undefined, from: string, to: string, unit?: string) {
  const w = new Where();
  attScope(ctx, w, 'e.site_id', site, 'e.position_id', unit);
  w.add('e.active = 1');
  const employees = all<{ id: number; name: string; code: string; position_title: string; site_name: string | null }>(
    ctx.db,
    `SELECT e.id, e.name, e.code, p.title AS position_title, s.name AS site_name FROM employees e JOIN positions p ON p.id = e.position_id LEFT JOIN sites s ON s.id = e.site_id ${w.sql()} ORDER BY s.sort, p.category, e.name`,
    w.params,
  );
  const ids = employees.map((e) => e.id);
  const records = ids.length
    ? all<{ id: number; employee_id: number; date: string; status: string; review_status: string | null; source: string; justification_status: string | null }>(
        ctx.db,
        `SELECT a.id, a.employee_id, a.date, a.status, a.review_status, a.source,
          (SELECT j.status FROM justifications j WHERE j.employee_id = a.employee_id AND a.date BETWEEN j.from_date AND j.to_date ORDER BY j.id DESC LIMIT 1) AS justification_status
         FROM attendance a WHERE a.date BETWEEN ? AND ? AND a.employee_id IN (${ids.map(() => '?').join(',')})`,
        [from, to, ...ids],
      )
    : [];
  const lastImport = get<{ filename: string; imported_at: string; imported_by_name: string }>(
    ctx.db,
    'SELECT b.filename, b.imported_at, u.name AS imported_by_name FROM import_batches b JOIN users u ON u.id = b.imported_by ORDER BY b.id DESC LIMIT 1',
  );
  return { from, to, employees, records, lastImport: lastImport ?? null };
}

/* ───────────────────────── CSV import ───────────────────────── */

const HEADER_ALIASES: Record<string, string> = {
  'رقم الموظف': 'code',
  'الرقم الوظيفي': 'code',
  employee_code: 'code',
  code: 'code',
  'التاريخ': 'date',
  date: 'date',
  'الحالة': 'status',
  status: 'status',
  'وقت الدخول': 'check_in',
  'الدخول': 'check_in',
  check_in: 'check_in',
  'وقت الخروج': 'check_out',
  'الخروج': 'check_out',
  check_out: 'check_out',
};

const STATUS_ALIASES: Record<string, AttStatus> = {
  present: 'present',
  absent: 'absent',
  late: 'late',
  early_leave: 'early_leave',
  ...Object.fromEntries(Object.entries(ATT_STATUS_LABELS).map(([k, v]) => [v, k as AttStatus])),
};

export interface ImportRow {
  line: number;
  code: string;
  employee_id: number | null;
  employee_name: string | null;
  date: string;
  status: AttStatus | null;
  check_in: string | null;
  check_out: string | null;
  errors: string[];
}

export function previewImport(ctx: Ctx, csvText: string): { rows: ImportRow[]; valid: number; invalid: number } {
  if (!can(ctx.user, 'attendance.manage')) throw forbidden();
  ctx.scope.assertType('attendance');
  const table = parseCsv(csvText);
  if (table.length < 2) throw badRequest('الملف فارغ أو لا يحتوي على صفوف بيانات');
  const header = table[0]!.map((h) => HEADER_ALIASES[h.trim()] ?? HEADER_ALIASES[h.trim().toLowerCase()] ?? '');
  for (const required of ['code', 'date', 'status']) {
    if (!header.includes(required)) throw badRequest('أعمدة الملف المطلوبة: رقم الموظف، التاريخ، الحالة، وقت الدخول، وقت الخروج');
  }
  const idx = (k: string) => header.indexOf(k);
  const seen = new Set<string>();
  const rows: ImportRow[] = [];
  for (let i = 1; i < table.length; i++) {
    const cells = table[i]!;
    const cell = (k: string) => (idx(k) >= 0 ? (cells[idx(k)] ?? '').trim() : '');
    const code = cell('code');
    const date = cell('date');
    const statusRaw = cell('status');
    const errors: string[] = [];
    const emp = code ? get<{ id: number; name: string; site_id: string | null; active: number; org_unit_id: number }>(ctx.db, 'SELECT e.id, e.name, e.site_id, e.active, p.org_unit_id FROM employees e JOIN positions p ON p.id = e.position_id WHERE e.code = ?', [code]) : undefined;
    if (!code) errors.push('رقم الموظف مفقود');
    else if (!emp) errors.push('رقم الموظف غير معروف');
    else if (emp.site_id && !ctx.scope.allowsSite(emp.site_id)) errors.push('الموظف خارج نطاق صلاحيتك');
    else if (!emp.site_id && !ctx.scope.allSites) errors.push('الموظف خارج نطاق صلاحيتك');
    else if (!ctx.scope.allowsUnit(emp.org_unit_id)) errors.push('الموظف خارج نطاق صلاحيتك');
    if (!isValidIsoDate(date)) errors.push('التاريخ غير صالح (yyyy-mm-dd)');
    else if (date > ctx.today) errors.push('تاريخ مستقبلي');
    const status = STATUS_ALIASES[statusRaw] ?? STATUS_ALIASES[statusRaw.toLowerCase()] ?? null;
    if (!status) errors.push('الحالة غير معروفة');
    const ci = cell('check_in') || null;
    const co = cell('check_out') || null;
    if (ci && !TIME_RE.test(ci)) errors.push('وقت الدخول غير صالح');
    if (co && !TIME_RE.test(co)) errors.push('وقت الخروج غير صالح');
    const key = `${code}|${date}`;
    if (seen.has(key)) errors.push('صف مكرر في الملف');
    seen.add(key);
    if (emp && isValidIsoDate(date) && get(ctx.db, 'SELECT id FROM attendance WHERE employee_id = ? AND date = ?', [emp.id, date])) {
      errors.push('يوجد سجل مسبق لهذا الموظف في هذا التاريخ');
    }
    rows.push({
      line: i + 1,
      code,
      employee_id: emp?.id ?? null,
      employee_name: emp?.name ?? null,
      date,
      status,
      check_in: status === 'absent' ? null : ci,
      check_out: status === 'absent' ? null : co,
      errors,
    });
  }
  const valid = rows.filter((r) => !r.errors.length).length;
  return { rows, valid, invalid: rows.length - valid };
}

/** Commits an import: re-validates on the server, inserts only valid rows and retains the batch. */
export function commitImport(ctx: Ctx, filename: string, csvText: string) {
  const preview = previewImport(ctx, csvText);
  const valid = preview.rows.filter((r) => !r.errors.length);
  if (!valid.length) throw badRequest('لا توجد صفوف صالحة للاستيراد');
  return tx(ctx.db, () => {
    const { id: batchId } = run(ctx.db, 'INSERT INTO import_batches (filename, imported_by, imported_at, row_count, skipped_count) VALUES (?,?,?,?,?)', [
      filename || 'attendance.csv',
      ctx.user.id,
      nowIso(),
      valid.length,
      preview.invalid,
    ]);
    const sites = new Set<string>();
    for (const r of valid) {
      run(
        ctx.db,
        `INSERT INTO attendance (employee_id, date, status, check_in, check_out, source, entered_by, import_batch_id, review_status, created_at)
         VALUES (?,?,?,?,?, 'import', ?,?,?,?)`,
        [r.employee_id!, r.date, r.status!, r.check_in, r.check_out, ctx.user.id, batchId, r.status === 'absent' ? 'pending' : null, nowIso()],
      );
      const s = get<{ site_id: string | null }>(ctx.db, 'SELECT site_id FROM employees WHERE id = ?', [r.employee_id!]);
      if (s?.site_id) sites.add(s.site_id);
    }
    writeAudit(ctx.db, ctx.user, {
      recordType: 'import_batch',
      recordId: batchId,
      ref: filename,
      action: 'import',
      after: { filename, inserted: valid.length, skipped: preview.invalid },
      sites: [...sites],
      source: 'import',
    });
    return { batchId, inserted: valid.length, skipped: preview.invalid };
  });
}

/* ───────────────────────── justifications ───────────────────────── */

export interface JustificationRow {
  id: number;
  employee_id: number;
  employee_name: string;
  employee_code: string;
  site_id: string | null;
  site_name: string | null;
  type: string;
  from_date: string;
  to_date: string;
  description: string | null;
  status: 'pending' | 'approved' | 'rejected';
  reviewer_id: number | null;
  reviewer_name: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  created_by_name: string;
  created_at: string;
}

const JUST_SELECT = `SELECT j.*, e.name AS employee_name, e.code AS employee_code, e.site_id, s.name AS site_name, rv.name AS reviewer_name, cu.name AS created_by_name
  FROM justifications j JOIN employees e ON e.id = j.employee_id LEFT JOIN sites s ON s.id = e.site_id
  LEFT JOIN users rv ON rv.id = j.reviewer_id JOIN users cu ON cu.id = j.created_by`;

export function listJustifications(ctx: Ctx, lq: ListQuery): { total: number; rows: JustificationRow[] } {
  const w = new Where();
  attScope(ctx, w, 'e.site_id', lq.site, 'e.position_id', lq.unit);
  if (lq.status && ['pending', 'approved', 'rejected'].includes(lq.status)) w.add('j.status = ?', lq.status);
  if (lq.kpi === 'pending') w.add(`j.status = 'pending'`);
  if (lq.range) w.add('j.from_date <= ? AND j.to_date >= ?', lq.range.end, lq.range.start);
  if (lq.q) w.add(`(e.name LIKE ? ESCAPE '\\' OR e.code LIKE ? ESCAPE '\\')`, likeParam(lq.q), likeParam(lq.q));
  const total = scalar(ctx.db, `SELECT COUNT(*) FROM justifications j JOIN employees e ON e.id = j.employee_id ${w.sql()}`, w.params);
  const rows = all<JustificationRow>(ctx.db, `${JUST_SELECT} ${w.sql()} ORDER BY (j.status = 'pending') DESC, j.from_date DESC${limitClause(lq)}`, w.params);
  return { total, rows };
}

export function getJustification(ctx: Ctx, id: number): JustificationRow {
  const w = new Where();
  attScope(ctx, w, 'e.site_id');
  w.add('j.id = ?', id);
  const row = get<JustificationRow>(ctx.db, `${JUST_SELECT} ${w.sql()}`, w.params);
  if (!row) throw notFound();
  return row;
}

export function justificationDetail(ctx: Ctx, id: number) {
  const record = getJustification(ctx, id);
  const covered = all<{ id: number; date: string; status: string; review_status: string | null }>(
    ctx.db,
    'SELECT id, date, status, review_status FROM attendance WHERE employee_id = ? AND date BETWEEN ? AND ? ORDER BY date',
    [record.employee_id, record.from_date, record.to_date],
  );
  return {
    record,
    covered,
    attachments: attachmentsFor(ctx.db, 'justification', [id]),
    timeline: timelineFor(ctx.db, [{ type: 'justification', ids: [id] }]),
    permissions: { review: can(ctx.user, 'justification.review') && record.status === 'pending' },
  };
}

export function createJustification(ctx: Ctx, body: Record<string, unknown>): JustificationRow {
  if (!can(ctx.user, 'attendance.manage')) throw forbidden();
  const employeeId = Number(body.employee_id);
  if (!Number.isInteger(employeeId)) throw badRequest('الحقل «الموظف» مطلوب', { field: 'employee_id' });
  const emp = employeeInScope(ctx, employeeId);
  const type = String(body.type ?? '');
  if (!(JUST_TYPES as readonly string[]).includes(type)) throw badRequest('نوع المبرر غير صالح', { field: 'type' });
  const from = String(body.from_date ?? '');
  const to = String(body.to_date ?? from);
  if (!isValidIsoDate(from)) throw badRequest('تاريخ غير صالح', { field: 'from_date' });
  if (!isValidIsoDate(to) || to < from) throw badRequest('تاريخ غير صالح', { field: 'to_date' });
  return tx(ctx.db, () => {
    const { id } = run(
      ctx.db,
      `INSERT INTO justifications (employee_id, type, from_date, to_date, description, status, created_by, created_at) VALUES (?,?,?,?,?, 'pending', ?, ?)`,
      [employeeId, type, from, to, typeof body.description === 'string' ? body.description.trim() || null : null, ctx.user.id, nowIso()],
    );
    writeAudit(ctx.db, ctx.user, {
      recordType: 'justification',
      recordId: id,
      ref: emp.code,
      action: 'create',
      after: { employee: emp.name, type, from_date: from, to_date: to, status: 'pending' },
      sites: [emp.site_id],
    });
    return getJustification(ctx, id);
  });
}

export function reviewJustification(ctx: Ctx, id: number, body: Record<string, unknown>): JustificationRow {
  if (!can(ctx.user, 'justification.review')) throw forbidden();
  const j = getJustification(ctx, id);
  if (j.status !== 'pending') throw conflict('تمت مراجعة هذا المبرر مسبقاً');
  const decision = String(body.decision ?? '');
  if (decision !== 'approved' && decision !== 'rejected') throw badRequest('القرار غير صالح', { field: 'decision' });
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (decision === 'rejected' && !note) throw badRequest('يلزم توضيح سبب الرفض', { field: 'note' });
  return tx(ctx.db, () => {
    run(ctx.db, 'UPDATE justifications SET status = ?, reviewer_id = ?, reviewed_at = ?, review_note = ? WHERE id = ?', [decision, ctx.user.id, nowIso(), note || null, id]);
    writeAudit(ctx.db, ctx.user, {
      recordType: 'justification',
      recordId: id,
      ref: j.employee_code,
      action: 'review',
      before: { status: j.status },
      after: { status: decision, review_note: note || null },
      sites: [j.site_id],
    });
    // The authorized decision classifies the covered absences.
    const newReview = decision === 'approved' ? 'justified' : 'unjustified';
    const affected = all<{ id: number; date: string }>(
      ctx.db,
      `SELECT id, date FROM attendance WHERE employee_id = ? AND date BETWEEN ? AND ? AND status = 'absent' AND review_status = 'pending'`,
      [j.employee_id, j.from_date, j.to_date],
    );
    for (const a of affected) {
      run(ctx.db, 'UPDATE attendance SET review_status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?', [
        newReview,
        ctx.user.id,
        nowIso(),
        `بناءً على مراجعة المبرر رقم ${id}`,
        a.id,
      ]);
      writeAudit(ctx.db, ctx.user, {
        recordType: 'attendance',
        recordId: a.id,
        ref: `${j.employee_code} ${a.date}`,
        action: 'review',
        before: { review_status: 'pending' },
        after: { review_status: newReview },
        sites: [j.site_id],
        source: `justification:${id}`,
      });
    }
    return getJustification(ctx, id);
  });
}

/* ───────────────────────── employees ───────────────────────── */

export interface EmployeeRow {
  id: number;
  code: string;
  name: string;
  position_id: number;
  position_title: string;
  position_category: string;
  position_is_key: number;
  position_is_loaded: number;
  site_id: string | null;
  site_name: string | null;
  employer: string;
  approval_status: string;
  approval_date: string | null;
  replaces_employee_id: number | null;
  replaces_name: string | null;
  active: number;
  removal_requested_date: string | null;
  replacement_due: string | null;
  private_docs_note?: string | null;
  created_at: string;
}

const EMP_SELECT = `SELECT e.*, p.title AS position_title, p.category AS position_category, p.is_key AS position_is_key, p.is_loaded AS position_is_loaded,
    s.name AS site_name, r.name AS replaces_name,
    CASE WHEN e.removal_requested_date IS NOT NULL THEN date(e.removal_requested_date, '+${REPLACEMENT_DAYS} days') END AS replacement_due
  FROM employees e JOIN positions p ON p.id = e.position_id LEFT JOIN sites s ON s.id = e.site_id LEFT JOIN employees r ON r.id = e.replaces_employee_id`;

function redact(ctx: Ctx, e: EmployeeRow): EmployeeRow {
  if (!can(ctx.user, 'employee.private_docs')) delete e.private_docs_note;
  return e;
}

export function listEmployees(ctx: Ctx, lq: ListQuery): { total: number; rows: EmployeeRow[] } {
  const w = new Where();
  attScope(ctx, w, 'e.site_id', lq.site, 'e.position_id', lq.unit);
  if (lq.status && (EMP_APPROVAL as readonly string[]).includes(lq.status)) w.add('e.approval_status = ?', lq.status);
  if (lq.raw.active !== 'all') w.add('e.active = 1');
  if (lq.raw.position) w.add('e.position_id = ?', Number(lq.raw.position));
  if (lq.kpi === 'replacement_pending') w.add('e.removal_requested_date IS NOT NULL AND NOT EXISTS (SELECT 1 FROM employees x WHERE x.replaces_employee_id = e.id)');
  if (lq.q) w.add(`(e.name LIKE ? ESCAPE '\\' OR e.code LIKE ? ESCAPE '\\' OR p.title LIKE ? ESCAPE '\\')`, likeParam(lq.q), likeParam(lq.q), likeParam(lq.q));
  const total = scalar(ctx.db, `SELECT COUNT(*) FROM employees e JOIN positions p ON p.id = e.position_id ${w.sql()}`, w.params);
  const rows = all<EmployeeRow>(ctx.db, `${EMP_SELECT} ${w.sql()} ORDER BY s.sort, p.category, e.name${limitClause(lq)}`, w.params).map((e) => redact(ctx, e));
  return { total, rows };
}

export function getEmployee(ctx: Ctx, id: number): EmployeeRow {
  const w = new Where();
  attScope(ctx, w, 'e.site_id');
  w.add('e.id = ?', id);
  const row = get<EmployeeRow>(ctx.db, `${EMP_SELECT} ${w.sql()}`, w.params);
  if (!row) throw notFound();
  return redact(ctx, row);
}

export function employeeDetail(ctx: Ctx, id: number) {
  const record = getEmployee(ctx, id);
  const recent = all<{ id: number; date: string; status: string; review_status: string | null; source: string }>(
    ctx.db,
    'SELECT id, date, status, review_status, source FROM attendance WHERE employee_id = ? ORDER BY date DESC LIMIT 30',
    [id],
  );
  const canPrivate = can(ctx.user, 'employee.private_docs');
  return {
    record,
    recentAttendance: recent,
    privateDocs: canPrivate ? attachmentsFor(ctx.db, 'employee', [id]) : null,
    timeline: timelineFor(ctx.db, [{ type: 'employee', ids: [id] }]),
    permissions: { manage: can(ctx.user, 'attendance.manage'), privateDocs: canPrivate },
  };
}

export function updateEmployee(ctx: Ctx, id: number, body: Record<string, unknown>): EmployeeRow {
  if (!can(ctx.user, 'attendance.manage')) throw forbidden();
  const before = getEmployee(ctx, id);
  const changes: Record<string, string | number | null> = {};
  if (body.approval_status !== undefined) {
    if (!(EMP_APPROVAL as readonly unknown[]).includes(body.approval_status)) throw badRequest('قيمة غير صالحة', { field: 'approval_status' });
    changes.approval_status = body.approval_status as string;
    if (body.approval_status === 'approved' && before.approval_status !== 'approved') changes.approval_date = ctx.today;
  }
  if (body.employer !== undefined) {
    if (!(EMPLOYERS as readonly unknown[]).includes(body.employer)) throw badRequest('قيمة غير صالحة', { field: 'employer' });
    changes.employer = body.employer as string;
  }
  if (body.removal_requested !== undefined) changes.removal_requested_date = body.removal_requested ? ctx.today : null;
  if (body.active !== undefined) changes.active = body.active ? 1 : 0;
  if (!Object.keys(changes).length) return before;
  return tx(ctx.db, () => {
    const keys = Object.keys(changes);
    run(ctx.db, `UPDATE employees SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => changes[k] ?? null), id]);
    // Vacancy bookkeeping: deactivation opens a vacancy; approval fills the oldest open one.
    if (changes.active === 0 && before.active === 1 && before.approval_status === 'approved') {
      run(ctx.db, 'INSERT INTO vacancies (position_id, site_id, since_date, note) VALUES (?,?,?,?)', [before.position_id, before.site_id, ctx.today, `شغور بعد خروج ${before.name}`]);
    }
    if (changes.approval_status === 'approved' && before.approval_status !== 'approved' && before.active === 1) {
      const v = get<{ id: number }>(ctx.db, 'SELECT id FROM vacancies WHERE position_id = ? AND filled_date IS NULL ORDER BY since_date LIMIT 1', [before.position_id]);
      if (v) run(ctx.db, 'UPDATE vacancies SET filled_date = ?, substitute_employee_id = ? WHERE id = ?', [ctx.today, id, v.id]);
    }
    const after = getEmployee(ctx, id);
    const d = diff(before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>);
    writeAudit(ctx.db, ctx.user, { recordType: 'employee', recordId: id, ref: after.code, action: 'update', before: d?.before, after: d?.after, sites: [after.site_id] });
    return after;
  });
}

/* ───────────────────────── coverage & vacancies ───────────────────────── */

export interface PositionCoverage {
  id: number;
  title: string;
  category: string;
  site_id: string | null;
  required_count: number;
  count_confirmed: number;
  is_key: number;
  is_loaded: number;
  shift_note: string | null;
  approved_occupied: number;
  pending_occupied: number;
  open_vacancies: number;
  vacancy_since: string | null;
  substitute_names: string | null;
}

function positionCoverage(ctx: Ctx, site: string | undefined, unit?: string): PositionCoverage[] {
  const w = new Where();
  attScope(ctx, w, 'p.site_id', site, 'p.id', unit);
  return all<PositionCoverage>(
    ctx.db,
    `SELECT p.*,
      (SELECT COUNT(*) FROM employees e WHERE e.position_id = p.id AND e.active = 1 AND e.approval_status = 'approved') AS approved_occupied,
      (SELECT COUNT(*) FROM employees e WHERE e.position_id = p.id AND e.active = 1 AND e.approval_status = 'pending') AS pending_occupied,
      (SELECT COUNT(*) FROM vacancies v WHERE v.position_id = p.id AND v.filled_date IS NULL) AS open_vacancies,
      (SELECT MIN(v.since_date) FROM vacancies v WHERE v.position_id = p.id AND v.filled_date IS NULL) AS vacancy_since,
      (SELECT group_concat(e.name, '، ') FROM employees e WHERE e.position_id = p.id AND e.active = 1 AND e.replaces_employee_id IS NOT NULL) AS substitute_names
     FROM positions p ${w.sql()} ORDER BY p.site_id, p.category, p.title`,
    w.params,
  );
}

export interface SiteCoverage {
  site_id: string | null;
  site_name: string;
  required: number;
  approved_occupied: number;
  percent: number | null;
  vacancies: number;
  oldest_vacancy: string | null;
  key_vacancies: number;
  counts_confirmed: boolean;
  positions: PositionCoverage[];
}

/** Coverage = approved occupied ÷ required (criterion #10). Loaded roles ("محمّلة") are excluded from the ratio. */
export function coverage(ctx: Ctx, site: string | undefined, unit?: string): { sites: SiteCoverage[]; project: SiteCoverage | null } {
  ctx.scope.assertType('attendance');
  const positions = positionCoverage(ctx, site, unit);
  const sites = all<{ id: string; name: string }>(ctx.db, 'SELECT id, name FROM sites ORDER BY sort').filter(
    (s) => ctx.scope.allowsSite(s.id) && (!site || site === s.id),
  );
  const build = (siteId: string | null, name: string): SiteCoverage => {
    const ps = positions.filter((p) => p.site_id === siteId);
    const counted = ps.filter((p) => !p.is_loaded);
    const required = counted.reduce((a, p) => a + p.required_count, 0);
    const occupied = counted.reduce((a, p) => a + Math.min(p.approved_occupied, p.required_count), 0);
    const since = ps.map((p) => p.vacancy_since).filter((x): x is string => !!x).sort();
    return {
      site_id: siteId,
      site_name: name,
      required,
      approved_occupied: occupied,
      percent: required ? Math.round((occupied / required) * 1000) / 10 : null,
      vacancies: ps.reduce((a, p) => a + p.open_vacancies, 0),
      oldest_vacancy: since[0] ?? null,
      key_vacancies: ps.filter((p) => p.is_key && p.open_vacancies > 0).length,
      counts_confirmed: counted.every((p) => !!p.count_confirmed),
      positions: ps,
    };
  };
  const projectPositions = positions.filter((p) => p.site_id === null);
  return {
    sites: sites.map((s) => build(s.id, s.name)),
    project: projectPositions.length && !site ? build(null, 'مستوى المشروع (كل المواقع)') : null,
  };
}

export interface VacancyRow {
  id: number;
  position_id: number;
  position_title: string;
  is_key: number;
  site_id: string | null;
  site_name: string | null;
  since_date: string;
  days_open: number;
  substitute_name: string | null;
  note: string | null;
}

export function vacancyWhere(ctx: Ctx, lq: ListQuery): Where {
  const w = new Where();
  attScope(ctx, w, 'v.site_id', lq.site, 'v.position_id', lq.unit);
  w.add('v.filled_date IS NULL');
  if (lq.kpi === 'key_vacancies' || lq.raw.key === '1') w.add('p.is_key = 1');
  if (lq.range) w.add('v.since_date <= ?', lq.range.end);
  return w;
}

export function listVacancies(ctx: Ctx, lq: ListQuery): { total: number; rows: VacancyRow[] } {
  const w = vacancyWhere(ctx, lq);
  const T = lit(ctx.today);
  const total = scalar(ctx.db, `SELECT COUNT(*) FROM vacancies v JOIN positions p ON p.id = v.position_id ${w.sql()}`, w.params);
  const rows = all<VacancyRow>(
    ctx.db,
    `SELECT v.id, v.position_id, p.title AS position_title, p.is_key, v.site_id, s.name AS site_name, v.since_date,
      CAST(julianday(${T}) - julianday(v.since_date) AS INTEGER) AS days_open, se.name AS substitute_name, v.note
     FROM vacancies v JOIN positions p ON p.id = v.position_id LEFT JOIN sites s ON s.id = v.site_id LEFT JOIN employees se ON se.id = v.substitute_employee_id
     ${w.sql()} ORDER BY v.since_date${limitClause(lq)}`,
    w.params,
  );
  return { total, rows };
}

export function countVacancies(ctx: Ctx, lq: ListQuery): number {
  if (!ctx.scope.canType('attendance')) return 0;
  const w = vacancyWhere(ctx, lq);
  return scalar(ctx.db, `SELECT COUNT(*) FROM vacancies v JOIN positions p ON p.id = v.position_id ${w.sql()}`, w.params);
}

export function employeeOptions(ctx: Ctx) {
  const w = new Where();
  attScope(ctx, w, 'e.site_id');
  w.add('e.active = 1');
  return all<{ id: number; name: string; code: string; site_id: string | null }>(
    ctx.db,
    `SELECT e.id, e.name, e.code, e.site_id FROM employees e ${w.sql()} ORDER BY e.name`,
    w.params,
  );
}

export function replacementDue(removalDate: string): string {
  return addDays(removalDate, REPLACEMENT_DAYS);
}
