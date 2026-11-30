import {
  NEXT_PARTY_LABELS,
  OBS_SEVERITY_LABELS,
  OBS_STATUS_LABELS,
  OBS_TYPE_LABELS,
  PRIORITY_LABELS,
  TX_STATUS_LABELS,
  TX_TYPE_LABELS,
  type ObsSeverity,
  type ObsType,
} from '../../shared/domain';
import type { ObservationRow } from '../repositories/observations';
import type { TransactionRow } from '../repositories/transactions';
import type { TelegramDeps } from './transport';

/** All user-facing Telegram text lives here. Arabic, Western digits, dd/MM/yyyy. */

export const TEXT = {
  notLinked: 'هذا الحساب غير مربوط. افتح المنصة ← حسابي ← ربط تليجرام',
  linkFailed: 'تعذر إتمام الربط. تحقق من الرمز أو أنشئ رابطاً جديداً من المنصة.',
  unlinked: 'تم إلغاء ربط حسابك. يمكنك الربط مجدداً من المنصة ← حسابي.',
  noAccess: 'لا يمكن الوصول إلى هذا السجل.',
  notAllowed: 'لا يمكن تنفيذ هذا الإجراء.',
  expired: 'انتهت هذه الخطوة. ابدأ من جديد.',
  cancelled: 'تم الإلغاء.',
  failed: 'تعذر تنفيذ الإجراء. حاول مرة أخرى أو استخدم المنصة.',
  unknown: 'لم أفهم الطلب. اختر من القائمة أو أرسل /help.',
  menu: 'القائمة الرئيسية',
  noTasks: 'لا توجد مهام مفتوحة مسندة إليك.',
  noOverdue: 'لا توجد سجلات متأخرة في نطاقك.',
  noObservations: 'لا توجد ملاحظات مفتوحة مسندة إليك.',
  newNoPermission: 'إنشاء المهام وإسنادها متاح لمشرف الطرف الأول فقط.',
  askSubject: 'مهمة جديدة — الخطوة 1 من 6\nاكتب موضوع المهمة (من 3 إلى 200 حرف).',
  badSubject: 'الموضوع يجب أن يكون من 3 إلى 200 حرف. اكتبه مرة أخرى.',
  askSite: 'الخطوة 2 من 6 — اختر الموقع:',
  askOwner: 'الخطوة 3 من 6 — اختر المسؤول:',
  noOwners: 'لا يوجد مستخدمون متاحون لهذا الموقع. اختر موقعاً آخر.',
  askDue: 'الخطوة 4 من 6 — اختر الموعد المستهدف، أو اكتبه بصيغة dd/MM/yyyy:',
  badDue: 'التاريخ غير صالح أو في الماضي. اكتبه بصيغة dd/MM/yyyy، مثل 15/12/2026.',
  askPriority: 'الخطوة 5 من 6 — اختر الأولوية:',
  askNextStep: 'الخطوة 6 من 6 — اكتب الخطوة التالية المطلوبة من المسؤول، أو اختر «تخطٍّ».',
  defaultNextStep: 'تنفيذ المهمة وتحديث حالتها',
  askReply: 'اكتب نص الرد:',
  askOutcome: 'اكتب نتيجة المعالجة لإغلاق المهمة:',
  askObsReply: 'اكتب الإجراء التصحيحي الذي تم أو سيتم تنفيذه:',
  askTransfer: 'اختر المسؤول الجديد:',
  askStatus: 'اختر الحالة الجديدة:',
  replied: 'تمت إضافة الرد.',
  closed: 'تم إغلاق المهمة.',
  transferred: 'تم تحويل المهمة.',
  statusChanged: 'تم تحديث الحالة.',
  obsReplied: 'تم تسجيل الإجراء التصحيحي. يُحال للتحقق من المنصة.',
  emptyText: 'النص فارغ. اكتب النص أو اضغط «إلغاء».',
  help: [
    'الأوامر المتاحة:',
    '/tasks — مهامي المفتوحة',
    '/overdue — السجلات المتأخرة',
    '/observations — ملاحظاتي',
    '/new — مهمة جديدة (للمشرف)',
    '/menu — القائمة الرئيسية',
    '/unlink — إلغاء ربط الحساب',
    '',
    'اعتماد المخرجات وقرارات الغياب والوقائع التعاقدية تتم من المنصة فقط.',
  ].join('\n'),
} as const;

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return 'غير محدد';
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/** Parses dd/MM/yyyy (also accepts Arabic-Indic digits and `-`). Returns ISO or null. */
export function parseDate(input: string): string | null {
  const normalized = input
    .trim()
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/-/g, '/');
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(normalized);
  if (!m) return null;
  const iso = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}

interface DueLike {
  due_date: string | null;
  is_overdue: number;
  overdue_days: number | null;
  days_left: number | null;
}

/** Arabic number agreement: يوم واحد، يومان، 3–10 أيام، 11+ يوماً. */
export function daysText(n: number): string {
  if (n === 1) return 'يوم واحد';
  if (n === 2) return 'يومان';
  if (n >= 3 && n <= 10) return `${n} أيام`;
  return `${n} يوماً`;
}

export function dueLine(r: DueLike): string {
  if (!r.due_date) return 'الموعد: غير محدد';
  if (r.is_overdue) return `🔴 متأخر ${daysText(r.overdue_days ?? 1)} — الموعد ${formatDate(r.due_date)}`;
  if (r.days_left === 0) return `🟠 يستحق اليوم — ${formatDate(r.due_date)}`;
  if (r.days_left !== null && r.days_left <= 7) return `🟠 متبقٍ ${daysText(r.days_left)} — الموعد ${formatDate(r.due_date)}`;
  return `⚪ الموعد ${formatDate(r.due_date)}`;
}

function marker(r: DueLike): string {
  return r.is_overdue ? '🔴' : r.days_left !== null && r.days_left <= 7 ? '🟠' : '⚪';
}

export function recordUrl(deps: TelegramDeps, path: 'transactions' | 'observations' | 'deliverables', id: number): string {
  return `${deps.publicUrl}/${path}?open=${id}`;
}

/** Telegram rejects URL buttons pointing to localhost/private hosts; those links go in the text instead. */
export function canUseUrlButton(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    if (host === 'localhost' || !host.includes('.')) return false;
    return !/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  } catch {
    return false;
  }
}

export function linkTail(url: string): string[] {
  return canUseUrlButton(url) ? [] : ['', `المنصة: ${url}`];
}

export function txCard(deps: TelegramDeps, r: TransactionRow, header?: string): string {
  const lines = [
    ...(header ? [header, ''] : []),
    deps.detail === 'minimal' ? r.ref : `${r.ref} — ${r.subject}`,
    `النوع: ${TX_TYPE_LABELS[r.type]} | الموقع: ${r.site_name}`,
    `الحالة: ${TX_STATUS_LABELS[r.status]} | الأولوية: ${PRIORITY_LABELS[r.priority]}`,
  ];
  if (r.status === 'completed') {
    lines.push(`أُغلقت في ${formatDate(r.closed_date)}`);
  } else {
    lines.push(dueLine(r));
    lines.push(`المسؤول: ${r.owner_name ?? 'غير محدد'}`);
    // next_party_name and next_step are free text: full mode only.
    const party = NEXT_PARTY_LABELS[r.next_party] ?? 'غير محدد';
    if (deps.detail === 'full') {
      lines.push(`الإجراء التالي لدى: ${r.next_party_name || party}`);
      lines.push(`الخطوة التالية: ${r.next_step ?? 'غير محددة'}`);
    } else {
      lines.push(`الإجراء التالي لدى: ${party}`);
    }
  }
  return [...lines, ...linkTail(recordUrl(deps, 'transactions', r.id))].join('\n');
}

export function txListLabel(deps: TelegramDeps, r: TransactionRow): string {
  const tail = deps.detail === 'minimal' ? formatDate(r.due_date) : r.subject.length > 40 ? `${r.subject.slice(0, 40)}…` : r.subject;
  return `${marker(r)} ${r.ref} — ${tail}`;
}

export function obsCard(deps: TelegramDeps, r: ObservationRow, header?: string): string {
  const lines = [
    ...(header ? [header, ''] : []),
    `${r.ref} — ملاحظة ${OBS_TYPE_LABELS[r.type as ObsType] ?? r.type}`,
    `الموقع: ${r.site_name} | الأهمية: ${OBS_SEVERITY_LABELS[r.severity as ObsSeverity] ?? r.severity}`,
    `الحالة: ${OBS_STATUS_LABELS[r.status]}`,
  ];
  if (r.status !== 'closed') {
    lines.push(dueLine(r));
    if (deps.detail === 'full') {
      lines.push(`الوصف: ${r.description.length > 300 ? `${r.description.slice(0, 300)}…` : r.description}`);
      lines.push(`الخطوة التالية: ${r.next_step ?? 'غير محددة'}`);
    }
  }
  return [...lines, ...linkTail(recordUrl(deps, 'observations', r.id))].join('\n');
}

export function obsListLabel(deps: TelegramDeps, r: ObservationRow): string {
  const tail = deps.detail === 'minimal' ? formatDate(r.due_date) : OBS_TYPE_LABELS[r.type as ObsType] ?? r.type;
  return `${marker(r)} ${r.ref} — ${tail}`;
}
