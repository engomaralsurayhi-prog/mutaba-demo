import { TX_STATUSES, TX_STATUS_LABELS } from '../../shared/domain';
import type { ObservationRow } from '../repositories/observations';
import type { TransactionRow } from '../repositories/transactions';
import { canUseUrlButton } from './format';
import type { InlineButton, InlineKeyboardMarkup, ReplyKeyboardMarkup } from './transport';

/** Plain Bot API markup objects (no grammy dependency, so tests can inspect them). */

export const LABELS = {
  tasks: 'مهامي',
  overdue: 'المتأخرة',
  observations: 'ملاحظاتي',
  newTask: 'مهمة جديدة',
  help: 'المساعدة',
} as const;

export const cb = (text: string, data: string): InlineButton => ({ text, callback_data: data });

export function inline(rows: InlineButton[][]): InlineKeyboardMarkup {
  return { inline_keyboard: rows.filter((r) => r.length > 0) };
}

export function mainKeyboard(canAssign: boolean): ReplyKeyboardMarkup {
  return {
    keyboard: [
      [{ text: LABELS.tasks }, { text: LABELS.overdue }],
      canAssign ? [{ text: LABELS.observations }, { text: LABELS.newTask }] : [{ text: LABELS.observations }],
      [{ text: LABELS.help }],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

export const cancelRow = (): InlineButton[] => [cb('إلغاء', 'x')];

export function openButton(url: string): InlineButton[] {
  return canUseUrlButton(url) ? [{ text: 'فتح في المنصة', url }] : [];
}

export interface TxPerms {
  assign: boolean;
  updateStatus: boolean;
  reply: boolean;
  close: boolean;
}

/** Only the actions the repository allows this user are offered (the action handlers re-check anyway). */
export function txActionsKeyboard(r: TransactionRow, p: TxPerms, url: string): InlineKeyboardMarkup {
  const open = r.status !== 'completed';
  return inline([
    open ? [...(p.reply ? [cb('إضافة رد', `ta:${r.id}:reply`)] : []), ...(p.close ? [cb('إغلاق', `ta:${r.id}:close`)] : [])] : [],
    open ? [...(p.updateStatus ? [cb('تغيير الحالة', `ta:${r.id}:status`)] : []), ...(p.assign ? [cb('تحويل', `ta:${r.id}:transfer`)] : [])] : [],
    [cb('تحديث', `tx:${r.id}`), ...openButton(url)],
  ]);
}

export function statusKeyboard(r: TransactionRow): InlineKeyboardMarkup {
  const options = TX_STATUSES.filter((s) => s !== 'completed' && s !== r.status);
  return inline([...options.map((s) => [cb(TX_STATUS_LABELS[s], `ts:${r.id}:${s}`)]), [cb('رجوع', `tx:${r.id}`)]]);
}

export function obsActionsKeyboard(r: ObservationRow, canReply: boolean, url: string): InlineKeyboardMarkup {
  return inline([canReply ? [cb('رد بالإجراء التصحيحي', `oa:${r.id}:reply`)] : [], [cb('تحديث', `ob:${r.id}`), ...openButton(url)]]);
}

export function linkOnlyKeyboard(url: string): InlineKeyboardMarkup | undefined {
  const row = openButton(url);
  return row.length ? inline([row]) : undefined;
}

export function pagerRow(prefix: string, page: number, pages: number): InlineButton[] {
  const row: InlineButton[] = [];
  if (page > 1) row.push(cb('السابق', `${prefix}:${page - 1}`));
  if (page < pages) row.push(cb('التالي', `${prefix}:${page + 1}`));
  return row;
}
