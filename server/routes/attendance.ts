import { Router } from 'express';
import {
  ABSENCE_REVIEW_LABELS,
  ATT_SOURCE_LABELS,
  ATT_STATUS_LABELS,
  EMPLOYER_LABELS,
  EMP_APPROVAL_LABELS,
  JUST_STATUS_LABELS,
  JUST_TYPE_LABELS,
  type Employer,
  type EmpApproval,
  type JustType,
} from '../../shared/domain';
import type { DB } from '../db/connection';
import { sendCsv } from '../lib/csv';
import { addDays, isValidIsoDate } from '../lib/dates';
import { badRequest, idParam, qs } from '../lib/http';
import {
  attendanceDetail,
  attendanceGrid,
  commitImport,
  coverage,
  createAttendance,
  createJustification,
  employeeDetail,
  employeeOptions,
  justificationDetail,
  listAttendance,
  listEmployees,
  listJustifications,
  listVacancies,
  previewImport,
  reviewAbsence,
  reviewJustification,
  updateEmployee,
  type AttendanceRow,
  type EmployeeRow,
  type JustificationRow,
  type VacancyRow,
} from '../repositories/attendance';
import { body, csvMeta, ctxOf, listQuery, respondList } from './util';

const unitQ = (req: Parameters<typeof qs>[0]) => (/^[1-9]\d{0,8}$/.test(qs(req, 'unit') ?? '') ? qs(req, 'unit') : undefined);

export function attendanceRouter(db: DB): Router {
  const r = Router();

  r.get('/', (req, res) => {
    const ctx = ctxOf(db, req);
    const lq = listQuery(ctx, req);
    respondList(res, ctx, lq, listAttendance(ctx, lq), {
      title: 'سجل الحضور اليومي',
      filename: 'attendance',
      columns: [
        { header: 'الموظف', value: (a: AttendanceRow) => a.employee_name },
        { header: 'الرقم الوظيفي', value: (a) => a.employee_code },
        { header: 'الوظيفة', value: (a) => a.position_title },
        { header: 'الموقع', value: (a) => a.site_name },
        { header: 'التاريخ', value: (a) => a.date },
        { header: 'الحالة', value: (a) => ATT_STATUS_LABELS[a.status] },
        { header: 'وقت الدخول', value: (a) => a.check_in },
        { header: 'وقت الخروج', value: (a) => a.check_out },
        { header: 'المصدر', value: (a) => ATT_SOURCE_LABELS[a.source] + (a.import_filename ? ` (${a.import_filename})` : '') },
        { header: 'المُدخل', value: (a) => a.entered_by_name },
        { header: 'المبرر', value: (a) => (a.justification_type ? `${JUST_TYPE_LABELS[a.justification_type as JustType]} — ${JUST_STATUS_LABELS[a.justification_status as 'pending']}` : '') },
        { header: 'نتيجة المراجعة', value: (a) => (a.review_status ? ABSENCE_REVIEW_LABELS[a.review_status] : '') },
      ],
    });
  });

  r.get('/grid', (req, res) => {
    const ctx = ctxOf(db, req);
    const to = qs(req, 'to') && isValidIsoDate(qs(req, 'to')) ? qs(req, 'to')! : ctx.today;
    const from = qs(req, 'from') && isValidIsoDate(qs(req, 'from')) ? qs(req, 'from')! : addDays(to, -13);
    if (from > to) throw badRequest('نطاق تاريخ غير صالح');
    const site = qs(req, 'site');
    res.json(attendanceGrid(ctx, site && site !== 'all' ? site : undefined, from, to, unitQ(req)));
  });

  r.post('/import/preview', (req, res) => {
    const ctx = ctxOf(db, req);
    const b = body(req);
    if (typeof b.csv !== 'string') throw badRequest('يلزم إرفاق ملف CSV');
    res.json(previewImport(ctx, b.csv));
  });

  r.post('/import/commit', (req, res) => {
    const ctx = ctxOf(db, req);
    const b = body(req);
    if (typeof b.csv !== 'string') throw badRequest('يلزم إرفاق ملف CSV');
    res.status(201).json(commitImport(ctx, String(b.filename ?? 'attendance.csv').slice(0, 200), b.csv));
  });

  r.get('/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(attendanceDetail(ctx, idParam(req)));
  });

  r.post('/', (req, res) => {
    const ctx = ctxOf(db, req);
    res.status(201).json(createAttendance(ctx, body(req)));
  });

  r.post('/:id/review', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(reviewAbsence(ctx, idParam(req), body(req)));
  });

  return r;
}

export function justificationsRouter(db: DB): Router {
  const r = Router();
  r.get('/', (req, res) => {
    const ctx = ctxOf(db, req);
    const lq = listQuery(ctx, req);
    respondList(res, ctx, lq, listJustifications(ctx, lq), {
      title: 'مبررات الغياب',
      filename: 'justifications',
      columns: [
        { header: 'الموظف', value: (j: JustificationRow) => j.employee_name },
        { header: 'الموقع', value: (j) => j.site_name },
        { header: 'النوع', value: (j) => JUST_TYPE_LABELS[j.type as JustType] },
        { header: 'من', value: (j) => j.from_date },
        { header: 'إلى', value: (j) => j.to_date },
        { header: 'الحالة', value: (j) => JUST_STATUS_LABELS[j.status] },
        { header: 'المراجع', value: (j) => j.reviewer_name },
        { header: 'ملاحظة المراجعة', value: (j) => j.review_note },
      ],
    });
  });
  r.get('/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(justificationDetail(ctx, idParam(req)));
  });
  r.post('/', (req, res) => {
    const ctx = ctxOf(db, req);
    res.status(201).json(createJustification(ctx, body(req)));
  });
  r.post('/:id/review', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(reviewJustification(ctx, idParam(req), body(req)));
  });
  return r;
}

export function employeesRouter(db: DB): Router {
  const r = Router();
  r.get('/', (req, res) => {
    const ctx = ctxOf(db, req);
    const lq = listQuery(ctx, req);
    respondList(res, ctx, lq, listEmployees(ctx, lq), {
      title: 'الموظفون',
      filename: 'employees',
      columns: [
        { header: 'الرقم الوظيفي', value: (e: EmployeeRow) => e.code },
        { header: 'الاسم', value: (e) => e.name },
        { header: 'الوظيفة', value: (e) => e.position_title },
        { header: 'الموقع', value: (e) => e.site_name ?? 'كل المواقع' },
        { header: 'الجهة', value: (e) => EMPLOYER_LABELS[e.employer as Employer] },
        { header: 'حالة الاعتماد', value: (e) => EMP_APPROVAL_LABELS[e.approval_status as EmpApproval] },
        { header: 'تاريخ الاعتماد', value: (e) => e.approval_date },
        { header: 'بديل لـ', value: (e) => e.replaces_name },
        { header: 'طلب استبعاد', value: (e) => e.removal_requested_date },
      ],
    });
  });
  r.get('/options', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(employeeOptions(ctx));
  });
  r.get('/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(employeeDetail(ctx, idParam(req)));
  });
  r.patch('/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(updateEmployee(ctx, idParam(req), body(req)));
  });
  return r;
}

export function coverageRouter(db: DB): Router {
  const r = Router();
  r.get('/coverage', (req, res) => {
    const ctx = ctxOf(db, req);
    const site = qs(req, 'site');
    const c = coverage(ctx, site && site !== 'all' ? site : undefined, unitQ(req));
    if (qs(req, 'format') === 'csv') {
      const rows = [...c.sites, ...(c.project ? [c.project] : [])].flatMap((s) => s.positions.map((p) => ({ s, p })));
      sendCsv(
        res,
        'coverage',
        [
          { header: 'الموقع', value: (x) => x.s.site_name },
          { header: 'الوظيفة', value: (x) => x.p.title },
          { header: 'رئيسية', value: (x) => (x.p.is_key ? 'نعم' : 'لا') },
          { header: 'محمّلة خارج جدول الكميات', value: (x) => (x.p.is_loaded ? 'نعم' : 'لا') },
          { header: 'العدد المطلوب', value: (x) => x.p.required_count },
          { header: 'العدد مؤكد؟', value: (x) => (x.p.count_confirmed ? 'مؤكد' : 'عدد افتراضي — للحسم') },
          { header: 'المشغول المعتمد', value: (x) => x.p.approved_occupied },
          { header: 'شواغر مفتوحة', value: (x) => x.p.open_vacancies },
          { header: 'شاغرة منذ', value: (x) => x.p.vacancy_since },
        ],
        rows,
        csvMeta(ctx, listQuery(ctx, req), 'التغطية الوظيفية', rows.length),
      );
      return;
    }
    res.json(c);
  });
  r.get('/vacancies', (req, res) => {
    const ctx = ctxOf(db, req);
    const lq = listQuery(ctx, req);
    respondList(res, ctx, lq, listVacancies(ctx, lq), {
      title: 'الوظائف الشاغرة',
      filename: 'vacancies',
      columns: [
        { header: 'الوظيفة', value: (v: VacancyRow) => v.position_title },
        { header: 'رئيسية', value: (v) => (v.is_key ? 'نعم' : 'لا') },
        { header: 'الموقع', value: (v) => v.site_name ?? 'كل المواقع' },
        { header: 'شاغرة منذ', value: (v) => v.since_date },
        { header: 'عدد أيام الشغور', value: (v) => v.days_open },
        { header: 'البديل', value: (v) => v.substitute_name },
      ],
    });
  });
  return r;
}
