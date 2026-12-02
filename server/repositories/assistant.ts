import { DL_STAGE_LABELS, FACT_STATUS_LABELS, OBS_STATUS_LABELS, TX_STATUS_LABELS } from '../../shared/domain';
import type { AssistantGroup, AssistantItem, AssistantResponse } from '../../shared/types';
import { writeAudit } from '../audit/audit';
import { can } from '../auth/session';
import { all } from '../db/connection';
import { countAttendance, coverage, listAttendance, listVacancies, countVacancies } from './attendance';
import { makeListQuery, type Ctx, type ListQuery } from './common';
import { countDeliverables, listDeliverables } from './deliverables';
import { countFacts, listFacts } from './facts';
import { countObservations, listObservations } from './observations';
import { countTransactions, listTransactions } from './transactions';

/**
 * «اسأل متابعة» — a rule-based assistant. No AI model and no external service: the question is matched
 * to an intent with Arabic keywords, and every answer is produced by the same scoped repository queries
 * the pages use. It therefore never invents data and never shows anything outside the user's scope.
 * It is read-only: it points to records, it never acts on them.
 */

const MAX_ITEMS = 5;

/** dd/mm/yyyy — the same date format the interface uses. */
function fmtArDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

/** Normalizes Arabic for matching: strips diacritics/tatweel and unifies alef, ta marbuta and ya forms. */
export function normalizeAr(s: string): string {
  return s
    .replace(/[ً-ْٰـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const has = (t: string, words: string[]) => words.some((w) => t.includes(w));

const KW = {
  overdue: ['متاخر', 'تاخر', 'فات موعد', 'فاتت', 'متجاوز'],
  dueSoon: ['مستحق', 'يستحق', 'تستحق', 'قريب', 'هذا الاسبوع', 'الاسبوع', 'قادم'],
  approval: ['اعتماد', 'يعتمد', 'اعتمد', 'للاعتماد'],
  absence: ['غياب', 'غايب', 'غائب', 'مبرر', 'حضور', 'الحضور'],
  vacancy: ['شاغر', 'شواغر', 'تغطيه', 'وظيفه', 'وظايف', 'نقص'],
  facts: ['واقعه', 'وقايع', 'وقائع', 'بند', 'تعاقدي'],
  summary: ['ملخص', 'وضعي', 'الوضع', 'لوحه', 'نظره عامه', 'وش عندي', 'ايش عندي', 'المطلوب مني'],
  help: ['مساعد', 'وش تقدر', 'ايش تقدر', 'ماذا تستطيع', 'كيف استخدم', 'مساعده', 'تساعد'],
  mineWords: ['علي', 'لي', 'مهامي', 'ملاحظاتي', 'مخرجاتي', 'عندي', 'مني'],
  minePhrases: ['المسند الي', 'المسنده الي', 'مسنده الي', 'اسندت الي'],
  tx: ['معامل', 'مهام', 'مهمه', 'اجتماع', 'قرار', 'وارد', 'صادر'],
  dl: ['مخرج', 'تقرير', 'خطه', 'دراسه'],
  obs: ['ملاحظ', 'ميداني'],
};

export const SUGGESTIONS = [
  'وش المتأخر عليّ؟',
  'ما الذي يستحق هذا الأسبوع؟',
  'مخرجات بانتظار الاعتماد',
  'الغياب بانتظار المراجعة',
  'الملاحظات المفتوحة في موقع X',
  'الوظائف الشاغرة',
  'ملخص وضعي',
];

interface Parsed {
  text: string;
  ref?: string;
  site?: string;
  siteName?: string;
  mine: boolean;
  modules: { tx: boolean; dl: boolean; obs: boolean };
}

function parse(ctx: Ctx, question: string): Parsed {
  const text = normalizeAr(question);
  const ref = question.toUpperCase().match(/\b(TR|DL|OB|CF)-\d{4}-\d{3}\b/)?.[0];
  // Site: match configured site names first ("موقع X"), then a bare site code (X / Y / Z) as a word.
  const sites = all<{ id: string; name: string }>(ctx.db, 'SELECT id, name FROM sites ORDER BY sort');
  let site: { id: string; name: string } | undefined = sites.find((s) => text.includes(normalizeAr(s.name)));
  if (!site) {
    const tokens = ` ${text.replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
    site = sites.find((s) => tokens.includes(` ${s.id.toLowerCase()} `));
  }
  const modules = { tx: has(text, KW.tx), dl: has(text, KW.dl), obs: has(text, KW.obs) };
  // Short words ("لي", "علي") are matched as whole words so they don't fire inside "اليوم" or a name.
  const words = new Set(text.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const mine = KW.mineWords.some((w) => words.has(w)) || has(text, KW.minePhrases);
  return { text, ref, site: site?.id, siteName: site?.name, mine, modules };
}

function href(path: string, params: Record<string, string | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
  const s = sp.toString();
  return s ? `${path}?${s}` : path;
}

function dueMeta(due: string | null, overdueDays: number | null | undefined, isOverdue: number | undefined): string {
  if (isOverdue && overdueDays) return `متأخر ${overdueDays} يوماً`;
  if (due) return `الموعد ${fmtArDate(due)}`;
  return 'بلا موعد';
}

// ---------- module queries (each count uses exactly the query its link reproduces) ----------

function txGroup(ctx: Ctx, title: string, kpi: string, p: Parsed, owner?: string): AssistantGroup | null {
  if (!ctx.scope.canType('transaction')) return null;
  const lq: ListQuery = makeListQuery(ctx.today, { kpi, site: p.site, owner, pageSize: MAX_ITEMS });
  const { total, rows } = listTransactions(ctx, lq);
  const items: AssistantItem[] = rows.map((r) => ({
    ref: r.ref,
    title: r.subject,
    meta: [r.site_name, r.owner_name ? `المسؤول: ${r.owner_name}` : null, TX_STATUS_LABELS[r.status], dueMeta(r.due_date, (r as { overdue_days?: number | null }).overdue_days, (r as { is_overdue?: number }).is_overdue)].filter(Boolean).join(' · '),
    tone: (r as { is_overdue?: number }).is_overdue ? 'danger' : 'neutral',
    link: `/transactions?id=${r.id}`,
  }));
  return { title, count: total, link: href('/transactions', { kpi, site: p.site, owner }), items };
}

function obsGroup(ctx: Ctx, title: string, kpi: string, p: Parsed, owner?: string): AssistantGroup | null {
  if (!ctx.scope.canType('observation')) return null;
  const { total, rows } = listObservations(ctx, makeListQuery(ctx.today, { kpi, site: p.site, owner, pageSize: MAX_ITEMS }));
  const items: AssistantItem[] = rows.map((r) => ({
    ref: r.ref,
    title: r.description,
    meta: [r.site_name, r.follow_up_name ? `المتابع: ${r.follow_up_name}` : null, OBS_STATUS_LABELS[r.status], dueMeta(r.due_date, (r as { overdue_days?: number | null }).overdue_days, r.is_overdue)].filter(Boolean).join(' · '),
    tone: r.is_overdue ? 'danger' : 'neutral',
    link: `/observations?id=${r.id}`,
  }));
  return { title, count: total, link: href('/observations', { kpi, site: p.site, owner }), items };
}

function dlGroup(ctx: Ctx, title: string, kpi: string, p: Parsed, owner?: string): AssistantGroup | null {
  if (!ctx.scope.canType('deliverable') || ctx.user.role === 'executor') return null;
  const { total, rows } = listDeliverables(ctx, makeListQuery(ctx.today, { kpi, site: p.site, owner, pageSize: MAX_ITEMS }));
  const items: AssistantItem[] = rows.map((r) => ({
    ref: r.ref,
    title: r.name,
    meta: [DL_STAGE_LABELS[r.stage], r.approval_due ? `موعد الاعتماد ${fmtArDate(r.approval_due)}` : null, r.approver_name ? `المعتمد: ${r.approver_name}` : null, r.is_overdue && r.overdue_days ? `متأخر ${r.overdue_days} يوماً` : null].filter(Boolean).join(' · '),
    tone: r.is_overdue ? 'danger' : 'neutral',
    link: `/deliverables?id=${r.id}`,
  }));
  return { title, count: total, link: href('/deliverables', { kpi, site: p.site, owner }), items };
}

function absenceGroup(ctx: Ctx, p: Parsed): AssistantGroup | null {
  if (!ctx.scope.canType('attendance')) return null;
  const kpi = 'pending_review';
  const { total, rows } = listAttendance(ctx, makeListQuery(ctx.today, { kpi, site: p.site, pageSize: MAX_ITEMS }));
  const items: AssistantItem[] = rows.map((r) => ({
    ref: fmtArDate(r.date),
    title: r.employee_name,
    meta: [r.site_name ?? 'كل المواقع', 'غائب — بانتظار مراجعة المخوّل', `المصدر: ${r.source === 'import' ? 'استيراد' : 'إدخال يدوي'} (${r.entered_by_name})`].join(' · '),
    tone: 'warning',
    link: `/attendance?id=${r.id}`,
  }));
  return { title: 'غياب بانتظار المراجعة', count: total, link: href('/attendance', { kpi, site: p.site }), items };
}

function vacancyGroup(ctx: Ctx, p: Parsed): AssistantGroup | null {
  if (!ctx.scope.canType('attendance')) return null;
  const lq = makeListQuery(ctx.today, { site: p.site, pageSize: MAX_ITEMS, tab: 'coverage' });
  const { total, rows } = listVacancies(ctx, lq);
  const items: AssistantItem[] = rows.map((r) => ({
    ref: r.is_key ? 'رئيسية' : 'شاغرة',
    title: r.position_title,
    meta: [r.site_name ?? 'كل المواقع', `شاغرة منذ ${fmtArDate(r.since_date)} (${r.days_open} يوماً)`, r.substitute_name ? `البديل: ${r.substitute_name}` : null].filter(Boolean).join(' · '),
    tone: r.is_key ? 'danger' : 'warning',
    link: href('/attendance', { tab: 'coverage', site: p.site }),
  }));
  return { title: 'وظائف شاغرة', count: total, link: href('/attendance', { tab: 'coverage', site: p.site }), items };
}

function factsGroup(ctx: Ctx, p: Parsed): AssistantGroup | null {
  if (!ctx.scope.canType('fact') || !can(ctx.user, 'facts.view')) return null;
  const kpi = 'open';
  const { total, rows } = listFacts(ctx, makeListQuery(ctx.today, { kpi, site: p.site, pageSize: MAX_ITEMS }));
  const items: AssistantItem[] = rows.map((r) => ({
    ref: r.ref,
    title: r.clause,
    meta: [FACT_STATUS_LABELS[r.status], `المدة ${r.duration_days} يوماً${r.ongoing ? ' (مستمرة)' : ''}`].join(' · '),
    tone: 'neutral',
    link: `/facts?id=${r.id}`,
  }));
  return { title: 'وقائع تعاقدية مفتوحة', count: total, link: href('/facts', { kpi, site: p.site }), items };
}

function refLookup(ctx: Ctx, p: Parsed): AssistantResponse {
  const ref = p.ref!;
  const prefix = ref.slice(0, 2);
  const lq = makeListQuery(ctx.today, { q: ref, pageSize: 10 });
  const pick = <T extends { ref: string }>(rows: T[]) => rows.find((r) => r.ref.toUpperCase() === ref);
  let item: AssistantItem | undefined;
  if (prefix === 'TR' && ctx.scope.canType('transaction')) {
    const r = pick(listTransactions(ctx, lq).rows);
    if (r) item = { ref: r.ref, title: r.subject, meta: [r.site_name, r.owner_name ? `المسؤول: ${r.owner_name}` : null, TX_STATUS_LABELS[r.status], r.next_step ? `الخطوة التالية: ${r.next_step}` : null, dueMeta(r.due_date, (r as { overdue_days?: number | null }).overdue_days, (r as { is_overdue?: number }).is_overdue)].filter(Boolean).join(' · '), tone: (r as { is_overdue?: number }).is_overdue ? 'danger' : 'neutral', link: `/transactions?id=${r.id}` };
  } else if (prefix === 'DL' && ctx.scope.canType('deliverable')) {
    const r = pick(listDeliverables(ctx, lq).rows);
    if (r) item = { ref: r.ref, title: r.name, meta: [DL_STAGE_LABELS[r.stage], r.approval_due ? `موعد الاعتماد ${fmtArDate(r.approval_due)}` : null, r.reviewer_name ? `المراجع: ${r.reviewer_name}` : null, r.approver_name ? `المعتمد: ${r.approver_name}` : null].filter(Boolean).join(' · '), tone: r.is_overdue ? 'danger' : 'neutral', link: `/deliverables?id=${r.id}` };
  } else if (prefix === 'OB' && ctx.scope.canType('observation')) {
    const r = pick(listObservations(ctx, lq).rows);
    if (r) item = { ref: r.ref, title: r.description, meta: [r.site_name, OBS_STATUS_LABELS[r.status], r.follow_up_name ? `المتابع: ${r.follow_up_name}` : null, dueMeta(r.due_date, null, r.is_overdue)].filter(Boolean).join(' · '), tone: r.is_overdue ? 'danger' : 'neutral', link: `/observations?id=${r.id}` };
  } else if (prefix === 'CF' && ctx.scope.canType('fact') && can(ctx.user, 'facts.view')) {
    const r = pick(listFacts(ctx, lq).rows);
    if (r) item = { ref: r.ref, title: r.clause, meta: [FACT_STATUS_LABELS[r.status], `المدة ${r.duration_days} يوماً`].join(' · '), tone: 'neutral', link: `/facts?id=${r.id}` };
  }
  if (!item) {
    return { answer: `لم أجد سجلاً بالرقم ${ref} ضمن صلاحياتك.`, groups: [], suggestions: SUGGESTIONS.slice(0, 3) };
  }
  return { answer: `هذا السجل ${ref}:`, groups: [{ title: 'السجل', count: 1, link: item.link, items: [item] }], suggestions: [] };
}

function summary(ctx: Ctx, p: Parsed): AssistantResponse {
  const me = ctx.user.role === 'leader' ? undefined : String(ctx.user.id);
  const q = (kpi: string, o = me) => makeListQuery(ctx.today, { kpi, site: p.site, owner: o });
  const lines: string[] = [];
  const mineLabel = me ? 'المسندة إليك' : 'ضمن نطاقك';
  if (ctx.scope.canType('transaction')) {
    lines.push(`معاملات ومهام ${mineLabel}: متأخرة ${countTransactions(ctx, q('overdue'))} · تستحق خلال 7 أيام ${countTransactions(ctx, q('due_soon'))}`);
  }
  if (ctx.scope.canType('observation')) {
    lines.push(`ملاحظات ميدانية ${mineLabel}: متأخرة ${countObservations(ctx, q('overdue'))} · مفتوحة ${countObservations(ctx, q('open'))}`);
  }
  if (ctx.scope.canType('deliverable') && ctx.user.role !== 'executor') {
    lines.push(`مخرجات ${me ? 'أنت مراجعها أو معتمدها' : 'ضمن نطاقك'}: بانتظار الاعتماد ${countDeliverables(ctx, q('awaiting_approval'))} · متأخرة ${countDeliverables(ctx, q('overdue'))}`);
  }
  if (ctx.scope.canType('attendance')) {
    lines.push(`ضمن نطاقك: غياب بانتظار المراجعة ${countAttendance(ctx, makeListQuery(ctx.today, { kpi: 'pending_review', site: p.site }))} · وظائف شاغرة ${countVacancies(ctx, makeListQuery(ctx.today, { site: p.site }))}`);
    const cov = coverage(ctx, p.site);
    if (cov.project && cov.project.percent != null) lines.push(`نسبة التغطية الوظيفية ضمن نطاقك: ${Math.round(cov.project.percent)}%`);
  }
  if (ctx.scope.canType('fact') && can(ctx.user, 'facts.view')) {
    lines.push(`وقائع تعاقدية مفتوحة ضمن نطاقك: ${countFacts(ctx, makeListQuery(ctx.today, { kpi: 'open', site: p.site }))}`);
  }
  return {
    answer: `ملخص وضعك${p.siteName ? ` في ${p.siteName}` : ''}:\n${lines.map((l) => `• ${l}`).join('\n')}`,
    groups: [],
    suggestions: ['وش المتأخر عليّ؟', 'مخرجات بانتظار الاعتماد', 'الغياب بانتظار المراجعة'],
  };
}

const HELP =
  'أنا مساعد «متابعة». أجيب من بيانات المنصة مباشرة، وضمن صلاحياتك فقط، ولا أنفّذ أي إجراء.\nجرّب أن تسأل عن: المتأخر، ما يستحق قريباً، المخرجات بانتظار الاعتماد، الغياب بانتظار المراجعة، الملاحظات، الوظائف الشاغرة، الوقائع التعاقدية، أو اكتب رقم سجل مثل TR-2026-038.';

export function ask(ctx: Ctx, question: string): AssistantResponse {
  const q = question.trim().slice(0, 300);
  const p = parse(ctx, q);
  const t = p.text;
  const res = answer(ctx, p, t);
  writeAudit(ctx.db, ctx.user, { recordType: 'assistant', recordId: null, action: 'ask', after: { question: q, groups: res.groups.map((g) => ({ title: g.title, count: g.count })) }, sites: p.site ? [p.site] : [] });
  return res;
}

function answer(ctx: Ctx, p: Parsed, t: string): AssistantResponse {
  if (!t) return { answer: HELP, groups: [], suggestions: SUGGESTIONS };
  if (p.ref) return refLookup(ctx, p);
  if (has(t, KW.help)) return { answer: HELP, groups: [], suggestions: SUGGESTIONS };
  if (has(t, KW.summary)) return summary(ctx, p);

  const me = String(ctx.user.id);
  const owner = p.mine && ctx.user.role !== 'leader' ? me : undefined;
  const where = `${owner ? ' المسندة إليك' : ''}${p.siteName ? ` في ${p.siteName}` : ''}`;
  const anyModule = p.modules.tx || p.modules.dl || p.modules.obs;
  const wantTx = !anyModule || p.modules.tx;
  const wantDl = !anyModule || p.modules.dl;
  const wantObs = !anyModule || p.modules.obs;
  const groups: (AssistantGroup | null)[] = [];
  let lead = '';

  if (has(t, KW.overdue)) {
    lead = `المتأخر${where}:`;
    if (wantTx) groups.push(txGroup(ctx, 'معاملات ومهام متأخرة', 'overdue', p, owner));
    if (wantObs) groups.push(obsGroup(ctx, 'ملاحظات ميدانية متأخرة', 'overdue', p, owner));
    if (wantDl) groups.push(dlGroup(ctx, 'مخرجات متأخرة', 'overdue', p, owner));
  } else if (has(t, KW.approval)) {
    lead = `مخرجات بانتظار الاعتماد${p.siteName ? ` في ${p.siteName}` : ''}:`;
    groups.push(dlGroup(ctx, 'بانتظار الاعتماد', 'awaiting_approval', p, owner));
  } else if (has(t, KW.dueSoon)) {
    lead = `ما يستحق خلال 7 أيام${where}:`;
    if (wantTx) groups.push(txGroup(ctx, 'معاملات ومهام تستحق قريباً', 'due_soon', p, owner));
    if (wantObs) groups.push(obsGroup(ctx, 'ملاحظات تستحق قريباً', 'due_soon', p, owner));
  } else if (has(t, KW.absence)) {
    lead = `الغياب بانتظار مراجعة المخوّل${p.siteName ? ` في ${p.siteName}` : ''} — لا يُصنَّف أي غياب «غير مبرر» إلا بقرار بشري:`;
    groups.push(absenceGroup(ctx, p));
  } else if (has(t, KW.vacancy)) {
    lead = `الوظائف الشاغرة${p.siteName ? ` في ${p.siteName}` : ''}:`;
    groups.push(vacancyGroup(ctx, p));
  } else if (has(t, KW.facts)) {
    lead = 'الوقائع التعاقدية المفتوحة (البند والمدة فقط — دون أي مبالغ):';
    groups.push(factsGroup(ctx, p));
  } else if (p.modules.obs) {
    lead = `الملاحظات الميدانية المفتوحة${where}:`;
    groups.push(obsGroup(ctx, 'ملاحظات مفتوحة', 'open', p, owner));
  } else if (p.modules.dl) {
    lead = `المخرجات المفتوحة${p.siteName ? ` في ${p.siteName}` : ''}:`;
    groups.push(dlGroup(ctx, 'مخرجات مفتوحة', 'open', p, owner));
  } else if (p.modules.tx) {
    lead = `المعاملات والمهام المفتوحة${where}:`;
    groups.push(txGroup(ctx, 'معاملات ومهام مفتوحة', 'open', p, owner));
  } else {
    return {
      answer: 'لم أفهم السؤال. أنا أجيب عن بيانات المنصة فقط — جرّب أحد هذه الأسئلة:',
      groups: [],
      suggestions: SUGGESTIONS,
    };
  }

  const visible = groups.filter((g): g is AssistantGroup => !!g);
  if (visible.length === 0) {
    return { answer: 'هذا النوع من السجلات خارج صلاحياتك.', groups: [], suggestions: SUGGESTIONS.slice(0, 3) };
  }
  const total = visible.reduce((n, g) => n + g.count, 0);
  if (total === 0) {
    return { answer: `${lead.replace(/:$/, '')}: لا يوجد شيء الآن.`, groups: [], suggestions: SUGGESTIONS.slice(0, 3) };
  }
  return { answer: lead, groups: visible.filter((g) => g.count > 0), suggestions: [] };
}
