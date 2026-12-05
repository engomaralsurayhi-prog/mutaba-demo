import { PRIORITIES, PRIORITY_LABELS, type Priority } from '../../../shared/domain';
import { can } from '../../auth/session';
import { all } from '../../db/connection';
import { addDays } from '../../lib/dates';
import { resolveOrgUnit, type Ctx } from '../../repositories/common';
import { createTransaction } from '../../repositories/transactions';
import { formatDate, parseDate, TEXT } from '../format';
import { cancelRow, cb, inline } from '../keyboards';
import { clearSession, setSession, type Session } from '../sessions';
import type { TelegramDeps } from '../transport';
import { assigneesForSite, shortName } from './common';
import { showTxCard } from './taskActions';

/**
 * «مهمة جديدة» guided flow: subject → site → owner → due → priority → next step → confirm.
 * State lives in telegram_sessions; every step validates that it is the expected step.
 */

type Step = 'subject' | 'site' | 'owner' | 'due' | 'priority' | 'next' | 'confirm';
export interface NewTaskData {
  step: Step;
  subject?: string;
  site_id?: string;
  site_name?: string;
  owner_id?: number;
  owner_name?: string;
  due_date?: string;
  priority?: Priority;
  next_step?: string;
}

const OWNER_PAGE = 8;
const DUE_OPTIONS: [string, number][] = [
  ['اليوم', 0],
  ['غداً', 1],
  ['بعد 3 أيام', 3],
  ['بعد أسبوع', 7],
  ['بعد أسبوعين', 14],
];

function save(deps: TelegramDeps, ctx: Ctx, chatId: string, data: NewTaskData) {
  setSession(deps, chatId, ctx.user.id, 'new', data);
}

export async function startNewTask(deps: TelegramDeps, ctx: Ctx, chatId: string): Promise<void> {
  if (!can(ctx.user, 'records.assign')) {
    await deps.transport.send(chatId, TEXT.newNoPermission);
    return;
  }
  save(deps, ctx, chatId, { step: 'subject' });
  await deps.transport.send(chatId, TEXT.askSubject, inline([cancelRow()]));
}

async function askSite(deps: TelegramDeps, ctx: Ctx, chatId: string) {
  const sites = all<{ id: string; name: string }>(deps.db, 'SELECT id, name FROM sites ORDER BY sort, id').filter((s) => ctx.scope.allowsSite(s.id));
  await deps.transport.send(chatId, TEXT.askSite, inline([...sites.map((s) => [cb(s.name, `nw:site:${s.id}`)]), cancelRow()]));
}

/** The task will belong to the creator's own unit, so only people who can see that unit are offered. */
function ownerMarkup(deps: TelegramDeps, ctx: Ctx, siteId: string, page: number) {
  const people = assigneesForSite(deps.db, siteId, null, null, resolveOrgUnit(ctx, null));
  const pages = Math.max(1, Math.ceil(people.length / OWNER_PAGE));
  const slice = people.slice((page - 1) * OWNER_PAGE, page * OWNER_PAGE);
  const pager = [
    ...(page > 1 ? [cb('السابق', `nw:ownpg:${page - 1}`)] : []),
    ...(page < pages ? [cb('التالي', `nw:ownpg:${page + 1}`)] : []),
  ];
  return { count: people.length, markup: inline([...slice.map((u) => [cb(shortName(u.name), `nw:own:${u.id}`)]), pager, cancelRow()]) };
}

function dueMarkup(ctx: Ctx) {
  const buttons = DUE_OPTIONS.map(([label, days]) => cb(`${label} (${formatDate(addDays(ctx.today, days))})`, `nw:due:${days}`));
  return inline([buttons.slice(0, 2), buttons.slice(2, 4), buttons.slice(4), cancelRow()]);
}

function priorityMarkup() {
  return inline([PRIORITIES.map((p) => cb(PRIORITY_LABELS[p], `nw:pri:${p}`)), cancelRow()]);
}

function summary(deps: TelegramDeps, d: NewTaskData): string {
  return [
    'مراجعة المهمة قبل الإنشاء:',
    deps.detail === 'minimal' ? null : `الموضوع: ${d.subject}`,
    `الموقع: ${d.site_name}`,
    `المسؤول: ${d.owner_name}`,
    `الموعد المستهدف: ${formatDate(d.due_date)}`,
    `الأولوية: ${d.priority ? PRIORITY_LABELS[d.priority] : ''}`,
    deps.detail === 'minimal' ? null : `الخطوة التالية: ${d.next_step}`,
  ]
    .filter((l): l is string => l !== null)
    .join('\n');
}

async function askConfirm(deps: TelegramDeps, ctx: Ctx, chatId: string, d: NewTaskData) {
  d.step = 'confirm';
  save(deps, ctx, chatId, d);
  await deps.transport.send(chatId, summary(deps, d), inline([[cb('تأكيد الإنشاء', 'nw:ok')], cancelRow()]));
}

/** Free-text input while the flow is active. */
export async function handleNewText(deps: TelegramDeps, ctx: Ctx, chatId: string, session: Session<NewTaskData>, text: string): Promise<void> {
  const d = session.data;
  const value = text.trim();
  switch (d.step) {
    case 'subject':
      if (value.length < 3 || value.length > 200) {
        await deps.transport.send(chatId, TEXT.badSubject, inline([cancelRow()]));
        return;
      }
      d.subject = value;
      d.step = 'site';
      save(deps, ctx, chatId, d);
      await askSite(deps, ctx, chatId);
      return;
    case 'due': {
      const iso = parseDate(value);
      if (!iso || iso < ctx.today) {
        await deps.transport.send(chatId, TEXT.badDue, dueMarkup(ctx));
        return;
      }
      d.due_date = iso;
      d.step = 'priority';
      save(deps, ctx, chatId, d);
      await deps.transport.send(chatId, TEXT.askPriority, priorityMarkup());
      return;
    }
    case 'next':
      if (!value) {
        await deps.transport.send(chatId, TEXT.emptyText, inline([[cb('تخطٍّ', 'nw:skip')], cancelRow()]));
        return;
      }
      d.next_step = value.slice(0, 300);
      await askConfirm(deps, ctx, chatId, d);
      return;
    default:
      await deps.transport.send(chatId, 'اختر من الأزرار في الرسالة السابقة، أو اضغط «إلغاء».');
  }
}

/** Button presses inside the flow. Returns a callback toast (or undefined). */
export async function handleNewCallback(deps: TelegramDeps, ctx: Ctx, chatId: string, messageId: number, session: Session<NewTaskData> | null, parts: string[]): Promise<string | undefined> {
  if (!session || session.flow !== 'new') return TEXT.expired;
  if (!can(ctx.user, 'records.assign')) {
    clearSession(deps, chatId);
    return TEXT.newNoPermission;
  }
  const d = session.data;
  const [kind, value] = parts;

  if (kind === 'site') {
    if (d.step !== 'site') return TEXT.expired;
    const site = all<{ id: string; name: string }>(deps.db, 'SELECT id, name FROM sites WHERE id = ?', [value ?? ''])[0];
    if (!site || !ctx.scope.allowsSite(site.id)) return 'الموقع خارج نطاقك.';
    const { count, markup } = ownerMarkup(deps, ctx, site.id, 1);
    if (!count) return TEXT.noOwners;
    d.site_id = site.id;
    d.site_name = site.name;
    d.step = 'owner';
    save(deps, ctx, chatId, d);
    await deps.transport.edit(chatId, messageId, `الموقع: ${site.name}\n\n${TEXT.askOwner}`, markup);
    return undefined;
  }

  if (kind === 'ownpg') {
    if (d.step !== 'owner' || !d.site_id) return TEXT.expired;
    await deps.transport.edit(chatId, messageId, `الموقع: ${d.site_name}\n\n${TEXT.askOwner}`, ownerMarkup(deps, ctx, d.site_id, Math.max(1, Number(value) || 1)).markup);
    return undefined;
  }

  if (kind === 'own') {
    if (d.step !== 'owner' || !d.site_id) return TEXT.expired;
    const person = assigneesForSite(deps.db, d.site_id, null, null, resolveOrgUnit(ctx, null)).find((u) => u.id === Number(value));
    if (!person) return 'المستخدم المختار غير متاح لهذا الموقع.';
    d.owner_id = person.id;
    d.owner_name = person.name;
    d.step = 'due';
    save(deps, ctx, chatId, d);
    await deps.transport.edit(chatId, messageId, `المسؤول: ${person.name}\n\n${TEXT.askDue}`, dueMarkup(ctx));
    return undefined;
  }

  if (kind === 'due') {
    if (d.step !== 'due') return TEXT.expired;
    const days = Number(value);
    if (!DUE_OPTIONS.some(([, n]) => n === days)) return TEXT.notAllowed;
    d.due_date = addDays(ctx.today, days);
    d.step = 'priority';
    save(deps, ctx, chatId, d);
    await deps.transport.edit(chatId, messageId, `الموعد المستهدف: ${formatDate(d.due_date)}\n\n${TEXT.askPriority}`, priorityMarkup());
    return undefined;
  }

  if (kind === 'pri') {
    if (d.step !== 'priority' || !(PRIORITIES as readonly string[]).includes(value ?? '')) return TEXT.expired;
    d.priority = value as Priority;
    d.step = 'next';
    save(deps, ctx, chatId, d);
    await deps.transport.edit(chatId, messageId, `الأولوية: ${PRIORITY_LABELS[d.priority]}\n\n${TEXT.askNextStep}`, inline([[cb('تخطٍّ', 'nw:skip')], cancelRow()]));
    return undefined;
  }

  if (kind === 'skip') {
    if (d.step !== 'next') return TEXT.expired;
    d.next_step = TEXT.defaultNextStep;
    await askConfirm(deps, ctx, chatId, d);
    return undefined;
  }

  if (kind === 'ok') {
    if (d.step !== 'confirm' || !d.subject || !d.site_id || !d.owner_id || !d.due_date || !d.priority) return TEXT.expired;
    const row = createTransaction(ctx, {
      subject: d.subject,
      type: 'task',
      site_id: d.site_id,
      owner_id: d.owner_id,
      due_date: d.due_date,
      priority: d.priority,
      next_step: d.next_step ?? TEXT.defaultNextStep,
      next_party: 'first_party',
      next_party_name: d.owner_name ?? null,
    });
    clearSession(deps, chatId);
    await deps.transport.edit(chatId, messageId, `تم إنشاء المهمة ${row.ref} وإسنادها إلى ${d.owner_name}.`);
    await showTxCard(deps, ctx, chatId, row.id);
    return 'تم إنشاء المهمة';
  }

  return TEXT.notAllowed;
}
