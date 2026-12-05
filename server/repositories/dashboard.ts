import { DUE_SOON_DAYS, REPLACEMENT_DAYS, type Period } from '../../shared/domain';
import type { AlertItem, DashboardResponse, KpiGroup, KpiItem, Tone } from '../../shared/types';
import { can } from '../auth/session';
import { all, run } from '../db/connection';
import { addDays, diffDays, nowIso } from '../lib/dates';
import { coverage, countAttendance, countVacancies, listAttendance, listEmployees, listVacancies } from './attendance';
import { makeListQuery, unpaged, type Ctx, type ListQuery } from './common';
import { countDeliverables, listDeliverables } from './deliverables';
import { countFacts } from './facts';
import { countObservations, listObservations } from './observations';
import { countTransactions, listTransactions } from './transactions';

export interface DashboardFilters {
  site?: string;
  unit?: string;
  period: Period;
  recordType?: string;
  owner?: string;
  status?: string;
  priority?: string;
}

function link(path: string, params: Record<string, string | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
  const s = sp.toString();
  return s ? `${path}?${s}` : path;
}

function pct(n: number, d: number): string {
  if (!d) return '—';
  return `${Math.round((n / d) * 1000) / 10}%`;
}

export function dashboard(ctx: Ctx, f: DashboardFilters): DashboardResponse {
  const base = { site: f.site, unit: f.unit, period: f.period };
  const show = (rt: string) => (!f.recordType || f.recordType === rt) && ctx.scope.canType(rt as 'transaction');

  // Each module receives exactly the filters its drill-down list will receive.
  const txParams = { ...base, owner: f.owner, status: f.status, priority: f.priority };
  const txQ = (kpi: string): ListQuery => makeListQuery(ctx.today, { ...txParams, kpi });
  const dlParams = { ...base, owner: f.owner };
  const dlQ = (kpi: string): ListQuery => makeListQuery(ctx.today, { ...dlParams, kpi });
  const obParams = { ...base, owner: f.owner };
  const obQ = (kpi: string): ListQuery => makeListQuery(ctx.today, { ...obParams, kpi });
  const atQ = (kpi: string): ListQuery => makeListQuery(ctx.today, { ...base, kpi });

  const txKpi = (key: string, label: string, tone?: Tone, context?: string): KpiItem => ({
    key,
    label,
    count: countTransactions(ctx, txQ(key)),
    link: link('/transactions', { ...txParams, kpi: key }),
    tone,
    context,
  });
  const dlKpi = (key: string, label: string, tone?: Tone, context?: string): KpiItem => ({
    key,
    label,
    count: countDeliverables(ctx, dlQ(key)),
    link: link('/deliverables', { ...dlParams, kpi: key }),
    tone,
    context,
  });
  const obKpi = (key: string, label: string, tone?: Tone): KpiItem => ({
    key,
    label,
    count: countObservations(ctx, obQ(key)),
    link: link('/observations', { ...obParams, kpi: key }),
    tone,
  });

  const groups: KpiGroup[] = [];

  // 1. First-party action queue (highest in hierarchy).
  const fp: KpiItem[] = [];
  if (show('transaction')) {
    fp.push(txKpi('fp_tasks', 'مهام بانتظار الطرف الأول', 'info'));
    fp.push(txKpi('fp_decisions', 'قرارات بانتظار الطرف الأول', 'info'));
  }
  if (show('deliverable')) fp.push(dlKpi('fp_approvals', 'اعتمادات مخرجات معلّقة', 'info'));
  if (fp.length) groups.push({ key: 'first_party', title: 'مطلوب من الطرف الأول', kpis: fp });

  if (show('transaction')) {
    groups.push({
      key: 'transactions',
      title: 'المعاملات',
      kpis: [
        txKpi('open', 'مفتوحة'),
        txKpi('overdue', 'متأخرة', 'danger'),
        txKpi('new', 'جديدة'),
        txKpi('awaiting', 'بانتظار رد/اعتماد', 'info'),
        txKpi('in_progress', 'قيد الإجراء'),
        txKpi('completed', 'مكتملة', 'success'),
      ],
    });
  }
  if (show('deliverable')) {
    groups.push({
      key: 'deliverables',
      title: 'المخرجات',
      kpis: [
        dlKpi('due', 'مستحقة', 'warning', `يشمل ما يحين موعد تقديمه خلال ${DUE_SOON_DAYS} أيام`),
        dlKpi('under_review', 'قيد المراجعة'),
        dlKpi('returned', 'معادة للاستكمال', 'warning'),
        dlKpi('overdue', 'متأخرة', 'danger'),
        dlKpi('received', 'مستلمة'),
        dlKpi('approved', 'معتمدة', 'success'),
      ],
    });
  }
  if (show('observation')) {
    groups.push({
      key: 'observations',
      title: 'الملاحظات',
      kpis: [obKpi('open', 'مفتوحة'), obKpi('overdue', 'متأخرة', 'danger'), obKpi('awaiting_verification', 'بانتظار التحقق', 'info')],
    });
  }
  let cov: DashboardResponse['coverage'] = null;
  if (show('attendance') && !ctx.scope.assignedOnly) {
    groups.push({
      key: 'attendance',
      title: 'الحضور والتغطية',
      kpis: [
        {
          key: 'today_present',
          label: 'حضور اليوم',
          count: countAttendance(ctx, atQ('today_present')),
          link: link('/attendance', { ...base, tab: 'daily', kpi: 'today_present' }),
          context: `من أصل ${countAttendance(ctx, atQ('today_all'))} سجلاً لليوم`,
        },
        {
          key: 'pending_review',
          label: 'غياب بانتظار المراجعة',
          count: countAttendance(ctx, atQ('pending_review')),
          link: link('/attendance', { ...base, tab: 'daily', kpi: 'pending_review' }),
          tone: 'warning',
        },
        {
          key: 'unjustified',
          label: 'غياب غير مبرر (بعد المراجعة)',
          count: countAttendance(ctx, atQ('unjustified')),
          link: link('/attendance', { ...base, tab: 'daily', kpi: 'unjustified' }),
          tone: 'danger',
        },
        {
          key: 'vacancies',
          label: 'وظائف شاغرة',
          count: countVacancies(ctx, atQ('vacancies')),
          link: link('/attendance', { ...base, tab: 'coverage', kpi: 'vacancies' }),
          tone: 'warning',
        },
      ],
    });
    const c = coverage(ctx, f.site, f.unit);
    cov = { ...c, link: link('/attendance', { site: f.site, unit: f.unit, tab: 'coverage' }) };
  }

  // Proposed operational performance metrics — clearly marked, no contractual KPI formulas.
  const perf: KpiItem[] = [];
  if (show('deliverable')) {
    const onTime = countDeliverables(ctx, dlQ('approved_on_time'));
    const dated = countDeliverables(ctx, dlQ('approved_dated'));
    perf.push({
      key: 'approved_on_time',
      label: 'الالتزام بمواعيد اعتماد المخرجات',
      count: onTime,
      link: link('/deliverables', { ...dlParams, kpi: 'approved_on_time' }),
      ratio: { numerator: onTime, denominator: dated, display: pct(onTime, dated) },
      context: `${onTime} من ${dated} مخرجاً معتمداً اعتُمد في موعده`,
      proposed: true,
    });
  }
  if (show('transaction')) {
    const done = countTransactions(ctx, txQ('completed'));
    const totalTx = countTransactions(ctx, makeListQuery(ctx.today, txParams));
    perf.push({
      key: 'completion',
      label: 'نسبة إنجاز المعاملات',
      count: done,
      link: link('/transactions', { ...txParams, kpi: 'completed' }),
      ratio: { numerator: done, denominator: totalTx, display: pct(done, totalTx) },
      context: `${done} مكتملة من ${totalTx}`,
      proposed: true,
    });
  }
  if (show('observation')) {
    const closed = listObservations(ctx, unpaged(obQ('closed'))).rows;
    const avg = closed.length ? closed.reduce((a, o) => a + Math.max(0, diffDays(o.closed_date ?? ctx.today, o.created_date)), 0) / closed.length : 0;
    perf.push({
      key: 'obs_close_time',
      label: 'متوسط زمن إغلاق الملاحظات',
      count: closed.length,
      link: link('/observations', { ...obParams, kpi: 'closed' }),
      ratio: { numerator: Math.round(avg * 10) / 10, denominator: closed.length, display: closed.length ? `${Math.round(avg * 10) / 10} يوم` : '—' },
      context: `محسوب من ${closed.length} ملاحظة مغلقة`,
      proposed: true,
    });
  }
  if (perf.length) groups.push({ key: 'performance', title: 'مؤشرات تشغيلية مقترحة', kpis: perf, note: 'مقترحة — تشغيلية من بيانات المنصة، بانتظار اعتماد تعريفات مؤشرات الأداء التعاقدية' });

  if (show('fact') && can(ctx.user, 'facts.view')) {
    groups.push({
      key: 'facts',
      title: 'الوقائع التعاقدية',
      kpis: [
        { key: 'open', label: 'وقائع مفتوحة', count: countFacts(ctx, makeListQuery(ctx.today, { ...base, kpi: 'open' })), link: link('/facts', { ...base, kpi: 'open' }) },
        {
          key: 'presented',
          label: 'معروضة على المخول',
          count: countFacts(ctx, makeListQuery(ctx.today, { ...base, kpi: 'presented' })),
          link: link('/facts', { ...base, kpi: 'presented' }),
          tone: 'info',
        },
      ],
      note: 'للتوثيق والعرض فقط — لا تحتسب المنصة أي مبالغ',
    });
  }

  const alerts = computeAlerts(ctx, f.site, f.unit);
  return {
    generatedAt: nowIso(),
    today: ctx.today,
    site: f.site ?? null,
    period: f.period,
    groups,
    coverage: cov,
    alerts: alerts.slice(0, 8),
    alertsUnread: alerts.filter((a) => !a.read).length,
  };
}

/* ───────────────────────── alerts (in-app only) ───────────────────────── */

export const ALERT_RULE_LABELS: Record<string, string> = {
  dl_due_soon: 'مخرج يقترب موعد تقديمه',
  dl_sub_overdue: 'مخرج تجاوز موعد التقديم',
  dl_received: 'مخرج مستلم بانتظار المراجعة',
  dl_awaiting_approval: 'مخرج بانتظار الاعتماد',
  tx_overdue: 'معاملة تجاوزت موعدها',
  key_vacancy: 'وظيفة رئيسية شاغرة',
  absence_pending: 'غياب بانتظار مراجعة',
  obs_verification: 'ملاحظة بانتظار التحقق',
  replacement_due: 'بديل مطلوب خلال 15 يوماً',
};

function plural(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${n} ${few}`;
  return `${n} ${many}`;
}
export function daysText(n: number): string {
  return plural(n, 'يوم واحد', 'يومان', 'أيام', 'يوماً');
}

/**
 * Computes alerts from current data. Every source query is scoped, so alerts never expose
 * out-of-scope records. Recipients follow section 7 of the concept.
 */
export function computeAlerts(ctx: Ctx, site?: string, unit?: string): AlertItem[] {
  const role = ctx.user.role;
  const uid = ctx.user.id;
  const out: Omit<AlertItem, 'read' | 'ruleLabel'>[] = [];
  const q = (o: Partial<ListQuery> = {}) => unpaged(makeListQuery(ctx.today, { site, unit, ...o }));
  const isSup = role === 'supervisor';

  if (ctx.scope.canType('deliverable')) {
    const dls = listDeliverables(ctx, q()).rows;
    for (const d of dls) {
      const site_id = d.site_ids.split(',')[0] ?? null;
      const site_name = d.site_names || null;
      const dlink = `/deliverables?id=${d.id}`;
      if (d.status === 'pending' && d.submission_due && !d.is_overdue && d.days_left !== null && d.days_left <= DUE_SOON_DAYS && isSup) {
        out.push({ key: `dl_due_soon:${d.id}:${d.submission_due}`, rule: 'dl_due_soon', title: d.name, ref: d.ref, link: dlink, site_id, site_name, date: d.submission_due, tone: 'warning', signal: `متبقي ${daysText(d.days_left)}` });
      }
      if (d.status === 'pending' && d.overdue_kind && (isSup || role === 'approver')) {
        out.push({ key: `dl_sub_overdue:${d.id}:${d.submission_due}`, rule: 'dl_sub_overdue', title: d.name, ref: d.ref, link: dlink, site_id, site_name, date: d.submission_due ?? ctx.today, tone: 'danger', signal: `متأخر ${daysText(d.overdue_days ?? 0)}` });
      }
      if (d.status === 'received' && d.reviewer_id === uid) {
        out.push({ key: `dl_received:${d.id}:${d.current_version}`, rule: 'dl_received', title: `${d.name} — الإصدار ${d.current_version}`, ref: d.ref, link: dlink, site_id, site_name, date: d.received_date ?? ctx.today, tone: 'info', signal: 'بانتظار المراجع' });
      }
      if (d.status === 'awaiting_approval' && role === 'approver') {
        out.push({ key: `dl_awaiting_approval:${d.id}:${d.current_version}`, rule: 'dl_awaiting_approval', title: d.name, ref: d.ref, link: dlink, site_id, site_name, date: d.review_date ?? ctx.today, tone: 'info', signal: 'بانتظار المعتمد' });
      }
    }
  }

  if (ctx.scope.canType('transaction') && (isSup || role === 'executor' || role === 'approver')) {
    const overdue = listTransactions(ctx, q({ kpi: 'overdue' })).rows;
    for (const t of overdue) {
      if (!isSup && t.owner_id !== uid) continue;
      out.push({ key: `tx_overdue:${t.id}:${t.due_date}`, rule: 'tx_overdue', title: t.subject, ref: t.ref, link: `/transactions?id=${t.id}`, site_id: t.site_id, site_name: t.site_name, date: t.due_date ?? ctx.today, tone: 'danger', signal: `متأخر ${daysText(t.overdue_days ?? 0)}` });
    }
  }

  if (ctx.scope.canType('attendance') && !ctx.scope.assignedOnly) {
    if (isSup || role === 'leader') {
      for (const v of listVacancies(ctx, q({ kpi: 'key_vacancies' })).rows) {
        out.push({ key: `key_vacancy:${v.id}`, rule: 'key_vacancy', title: `${v.position_title} — شاغرة منذ ${v.since_date}`, ref: null, link: `/attendance?tab=coverage&kpi=vacancies`, site_id: v.site_id, site_name: v.site_name, date: v.since_date, tone: 'warning', signal: `شاغرة منذ ${daysText(v.days_open)}` });
      }
    }
    if (isSup) {
      for (const a of listAttendance(ctx, q({ kpi: 'pending_review' })).rows) {
        out.push({ key: `absence_pending:${a.id}`, rule: 'absence_pending', title: `${a.employee_name} — غياب ${a.date}`, ref: a.employee_code, link: `/attendance?tab=daily&kpi=pending_review&id=${a.id}`, site_id: a.site_id, site_name: a.site_name, date: a.date, tone: 'warning', signal: 'بانتظار المراجعة' });
      }
      for (const e of listEmployees(ctx, q({ kpi: 'replacement_pending' })).rows) {
        const due = addDays(e.removal_requested_date!, REPLACEMENT_DAYS);
        const left = diffDays(due, ctx.today);
        out.push({
          key: `replacement_due:${e.id}`,
          rule: 'replacement_due',
          title: `بديل لـ ${e.name} (${e.position_title})`,
          ref: e.code,
          link: `/attendance?tab=employees&id=${e.id}`,
          site_id: e.site_id,
          site_name: e.site_name,
          date: due,
          tone: left < 0 ? 'danger' : 'warning',
          signal: left < 0 ? `متأخر ${daysText(-left)}` : `متبقي ${daysText(left)}`,
        });
      }
    }
  }

  if (ctx.scope.canType('observation')) {
    for (const o of listObservations(ctx, q({ kpi: 'awaiting_verification' })).rows) {
      if (o.created_by !== uid) continue;
      out.push({ key: `obs_verification:${o.id}:${o.updated_at}`, rule: 'obs_verification', title: o.description, ref: o.ref, link: `/observations?id=${o.id}`, site_id: o.site_id, site_name: o.site_name, date: o.updated_at.slice(0, 10), tone: 'info', signal: 'بانتظار التحقق' });
    }
  }

  const reads = new Set(all<{ alert_key: string }>(ctx.db, 'SELECT alert_key FROM alert_reads WHERE user_id = ?', [uid]).map((r) => r.alert_key));
  return out
    .map((a) => ({ ...a, ruleLabel: ALERT_RULE_LABELS[a.rule] ?? a.rule, read: reads.has(a.key) }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

export function markAlertsRead(ctx: Ctx, keys: string[]): number {
  const now = nowIso();
  let n = 0;
  for (const k of keys.slice(0, 500)) {
    if (typeof k !== 'string' || k.length > 200) continue;
    n += run(ctx.db, 'INSERT OR IGNORE INTO alert_reads (user_id, alert_key, read_at) VALUES (?,?,?)', [ctx.user.id, k, now]).changes;
  }
  return n;
}

export function unreadAlertCount(ctx: Ctx): number {
  return computeAlerts(ctx).filter((a) => !a.read).length;
}
