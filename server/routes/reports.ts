import { Router, type Response } from 'express';
import {
  ATT_STATUS_LABELS,
  DL_STAGE_LABELS,
  FACT_STATUS_LABELS,
  OBS_STATUS_LABELS,
  TX_STATUS_LABELS,
  TX_TYPE_LABELS,
} from '../../shared/domain';
import { can } from '../auth/session';
import type { DB } from '../db/connection';
import { csvTextLines, toCsv } from '../lib/csv';
import { addDays } from '../lib/dates';
import { forbidden, notFound } from '../lib/http';
import { listAttendance, listVacancies } from '../repositories/attendance';
import { makeListQuery, unpaged, type Ctx, type ListQuery } from '../repositories/common';
import { dashboard } from '../repositories/dashboard';
import { listDeliverables } from '../repositories/deliverables';
import { listFacts } from '../repositories/facts';
import { listObservations } from '../repositories/observations';
import { listTransactions } from '../repositories/transactions';
import { csvMeta, ctxOf, listQuery } from './util';

type Cell = string | number | null;
interface Section {
  title: string;
  columns: { key: string; label: string }[];
  rows: Record<string, Cell>[];
  total: number;
  note?: string;
}

export const REPORTS = [
  { key: 'daily', title: 'موجز يومي', periodicity: 'يومي', description: 'حضور اليوم، الشواغر، المتأخرات الجديدة' },
  { key: 'weekly', title: 'متابعة أسبوعية', periodicity: 'أسبوعي', description: 'المعاملات المفتوحة والمتأخرة، المخرجات القادمة خلال 14 يوماً، الملاحظات' },
  { key: 'monthly', title: 'تقرير شهري للقيادة', periodicity: 'شهري', description: 'المؤشرات، الالتزام بالمواعيد، التغطية لكل موقع، الوقائع المعروضة' },
  { key: 'facts', title: 'سجل الوقائع', periodicity: 'عند الطلب', description: 'الوقائع مع أدلتها لممثل الطرف الأول (للمصرح لهم)' },
] as const;

function txSection(ctx: Ctx, lq: ListQuery, title: string): Section {
  if (!ctx.scope.canType('transaction')) return { title, columns: [], rows: [], total: 0, note: 'خارج نطاق صلاحيتك' };
  const r = listTransactions(ctx, unpaged(lq));
  return {
    title,
    total: r.total,
    columns: [
      { key: 'ref', label: 'الرقم المرجعي' },
      { key: 'subject', label: 'الموضوع' },
      { key: 'type', label: 'النوع' },
      { key: 'site', label: 'الموقع' },
      { key: 'status', label: 'الحالة' },
      { key: 'owner', label: 'المسؤول' },
      { key: 'due', label: 'الموعد المستهدف' },
      { key: 'late', label: 'أيام التأخير' },
      { key: 'next', label: 'الخطوة التالية' },
    ],
    rows: r.rows.map((t) => ({
      ref: t.ref,
      subject: t.subject,
      type: TX_TYPE_LABELS[t.type],
      site: t.site_name,
      status: TX_STATUS_LABELS[t.status],
      owner: t.owner_name,
      due: t.due_date,
      late: t.is_overdue ? t.overdue_days : null,
      next: t.next_step,
    })),
  };
}

function dlSection(ctx: Ctx, lq: ListQuery, title: string): Section {
  if (!ctx.scope.canType('deliverable')) return { title, columns: [], rows: [], total: 0, note: 'خارج نطاق صلاحيتك' };
  const r = listDeliverables(ctx, unpaged(lq));
  return {
    title,
    total: r.total,
    columns: [
      { key: 'ref', label: 'المرجع' },
      { key: 'name', label: 'المخرج' },
      { key: 'sites', label: 'المواقع' },
      { key: 'sub', label: 'موعد التقديم' },
      { key: 'appr', label: 'موعد الاعتماد' },
      { key: 'stage', label: 'الحالة' },
      { key: 'late', label: 'أيام التأخير' },
    ],
    rows: r.rows.map((d) => ({
      ref: d.ref,
      name: d.name,
      sites: d.site_names,
      sub: d.submission_due ?? 'غير محدد',
      appr: d.approval_due ?? 'غير محدد',
      stage: DL_STAGE_LABELS[d.stage],
      late: d.is_overdue ? d.overdue_days : null,
    })),
  };
}

function obsSection(ctx: Ctx, lq: ListQuery, title: string): Section {
  if (!ctx.scope.canType('observation')) return { title, columns: [], rows: [], total: 0, note: 'خارج نطاق صلاحيتك' };
  const r = listObservations(ctx, unpaged(lq));
  return {
    title,
    total: r.total,
    columns: [
      { key: 'ref', label: 'الرقم' },
      { key: 'desc', label: 'الوصف' },
      { key: 'site', label: 'الموقع' },
      { key: 'status', label: 'الحالة' },
      { key: 'due', label: 'الموعد' },
      { key: 'late', label: 'أيام التأخير' },
    ],
    rows: r.rows.map((o) => ({
      ref: o.ref,
      desc: o.description,
      site: o.site_name,
      status: OBS_STATUS_LABELS[o.status],
      due: o.due_date,
      late: o.is_overdue ? o.overdue_days : null,
    })),
  };
}

function buildReport(ctx: Ctx, key: string, base: ListQuery): { title: string; sections: Section[] } {
  const q = (o: Partial<ListQuery>) => makeListQuery(ctx.today, { site: base.site, unit: base.unit, period: base.period, range: base.range, ...o });
  switch (key) {
    case 'daily': {
      const sections: Section[] = [];
      if (ctx.scope.canType('attendance') && !ctx.scope.assignedOnly) {
        const att = listAttendance(ctx, unpaged(q({ kpi: 'today_all' })));
        sections.push({
          title: `حضور اليوم (${ctx.today})`,
          total: att.total,
          columns: [
            { key: 'emp', label: 'الموظف' },
            { key: 'site', label: 'الموقع' },
            { key: 'status', label: 'الحالة' },
            { key: 'in', label: 'الدخول' },
            { key: 'out', label: 'الخروج' },
            { key: 'source', label: 'المصدر' },
          ],
          rows: att.rows.map((a) => ({
            emp: a.employee_name,
            site: a.site_name,
            status: ATT_STATUS_LABELS[a.status],
            in: a.check_in,
            out: a.check_out,
            source: a.source === 'import' ? 'استيراد' : `إدخال يدوي — ${a.entered_by_name}`,
          })),
        });
        const vac = listVacancies(ctx, unpaged(q({ range: null })));
        sections.push({
          title: 'الوظائف الشاغرة',
          total: vac.total,
          columns: [
            { key: 'pos', label: 'الوظيفة' },
            { key: 'site', label: 'الموقع' },
            { key: 'since', label: 'شاغرة منذ' },
            { key: 'days', label: 'أيام الشغور' },
          ],
          rows: vac.rows.map((v) => ({ pos: v.position_title, site: v.site_name ?? 'كل المواقع', since: v.since_date, days: v.days_open })),
        });
      }
      const recent = { range: { start: addDays(ctx.today, -7), end: addDays(ctx.today, -1) } };
      const tx = txSection(ctx, q({ kpi: 'overdue', range: null }), 'معاملات متأخرة جديدة (تجاوزت موعدها خلال آخر 7 أيام)');
      tx.rows = tx.rows.filter((r) => typeof r.due === 'string' && r.due >= recent.range.start);
      tx.total = tx.rows.length;
      sections.push(tx);
      return { title: 'موجز يومي', sections };
    }
    case 'weekly':
      return {
        title: 'متابعة أسبوعية',
        sections: [
          txSection(ctx, q({ kpi: 'open', range: null }), 'المعاملات المفتوحة'),
          txSection(ctx, q({ kpi: 'overdue', range: null }), 'المعاملات المتأخرة'),
          dlSection(ctx, q({ kpi: 'due_14', range: null }), 'المخرجات المستحقة التقديم خلال 14 يوماً'),
          obsSection(ctx, q({ kpi: 'open', range: null }), 'الملاحظات المفتوحة'),
        ],
      };
    case 'monthly': {
      const d = dashboard(ctx, { site: base.site, unit: base.unit, period: base.period === 'all' ? 'this_month' : base.period });
      const sections: Section[] = d.groups.map((g) => ({
        title: g.title,
        total: g.kpis.length,
        note: g.note,
        columns: [
          { key: 'label', label: 'المؤشر' },
          { key: 'value', label: 'القيمة' },
          { key: 'context', label: 'السياق' },
        ],
        rows: g.kpis.map((k) => ({ label: k.label + (k.proposed ? ' (مقترح)' : ''), value: k.ratio ? k.ratio.display : k.count, context: k.context ?? null })),
      }));
      if (d.coverage) {
        sections.push({
          title: 'التغطية لكل موقع (المشغول المعتمد ÷ المطلوب)',
          total: d.coverage.sites.length,
          note: 'الأعداد المطلوبة افتراضية — للحسم من جدول الكميات',
          columns: [
            { key: 'site', label: 'الموقع' },
            { key: 'occ', label: 'المشغول المعتمد / المطلوب' },
            { key: 'pct', label: 'النسبة' },
            { key: 'vac', label: 'الشواغر' },
            { key: 'oldest', label: 'أقدم شغور منذ' },
          ],
          rows: d.coverage.sites.map((s) => ({
            site: s.site_name,
            occ: `${s.approved_occupied} / ${s.required}`,
            pct: s.percent == null ? '—' : `${s.percent}%`,
            vac: s.vacancies,
            oldest: s.oldest_vacancy,
          })),
        });
      }
      if (ctx.scope.canType('fact') && can(ctx.user, 'facts.view')) {
        const f = listFacts(ctx, unpaged(q({ kpi: 'presented' })));
        sections.push({
          title: 'الوقائع المعروضة على المخول',
          total: f.total,
          columns: [
            { key: 'ref', label: 'المرجع' },
            { key: 'clause', label: 'البند' },
            { key: 'start', label: 'تاريخ البدء' },
            { key: 'dur', label: 'المدة (أيام)' },
          ],
          rows: f.rows.map((x) => ({ ref: x.ref, clause: x.clause, start: x.start_date, dur: x.duration_days })),
        });
      }
      return { title: 'تقرير شهري للقيادة', sections };
    }
    case 'facts': {
      if (!ctx.scope.canType('fact') || !can(ctx.user, 'facts.view')) throw forbidden('سجل الوقائع متاح للمصرح لهم فقط');
      const f = listFacts(ctx, unpaged(q({})));
      return {
        title: 'سجل الوقائع',
        sections: [
          {
            title: 'الوقائع التعاقدية (للتوثيق والعرض؛ لا يحتسب غرامات ولا يصدر قرارات)',
            total: f.total,
            columns: [
              { key: 'ref', label: 'المرجع' },
              { key: 'clause', label: 'البند المرتبط' },
              { key: 'desc', label: 'الوصف' },
              { key: 'start', label: 'البدء' },
              { key: 'end', label: 'الانتهاء' },
              { key: 'dur', label: 'المدة (أيام)' },
              { key: 'status', label: 'الحالة' },
              { key: 'evidence', label: 'عدد الأدلة' },
              { key: 'decision', label: 'قرار المخول' },
            ],
            rows: f.rows.map((x) => ({
              ref: x.ref,
              clause: x.clause,
              desc: x.description,
              start: x.start_date,
              end: x.end_date ?? 'مستمرة',
              dur: x.duration_days,
              status: FACT_STATUS_LABELS[x.status],
              evidence: x.evidence_count,
              decision: x.decision_note,
            })),
          },
        ],
      };
    }
    default:
      throw notFound();
  }
}

function sendReportCsv(res: Response, ctx: Ctx, lq: ListQuery, key: string, rep: { title: string; sections: Section[] }) {
  const parts: string[] = [];
  const meta = csvMeta(ctx, lq, rep.title, rep.sections.reduce((a, s) => a + s.total, 0));
  parts.push(csvTextLines(meta));
  for (const s of rep.sections) {
    const body = toCsv(
      s.columns.map((c) => ({ header: c.label, value: (r: Record<string, Cell>) => r[c.key] })),
      s.rows,
      [`${s.title} — ${s.total} سجل${s.note ? ` — ${s.note}` : ''}`],
    ).replace(/^﻿/, '');
    parts.push(body);
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="report-${key}.csv"`);
  res.send('﻿' + parts.join('\r\n'));
}

export function reportsRouter(db: DB): Router {
  const r = Router();
  r.get('/', (_req, res) => {
    res.json({ reports: REPORTS, pdf: { available: false, note: 'تصدير PDF غير متاح في النسخة الأولى' } });
  });
  r.get('/:key', (req, res) => {
    const ctx = ctxOf(db, req);
    const lq = listQuery(ctx, req);
    const key = String(req.params.key);
    const rep = buildReport(ctx, key, lq);
    if (lq.format === 'csv') return sendReportCsv(res, ctx, lq, key, rep);
    res.json({ key, ...rep, generatedAt: new Date().toISOString(), site: lq.site ?? null, unit: lq.unit ?? null, period: lq.period, range: lq.range });
  });
  return r;
}
