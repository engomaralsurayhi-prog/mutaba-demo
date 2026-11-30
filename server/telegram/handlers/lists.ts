import { can } from '../../auth/session';
import { makeListQuery, type Ctx } from '../../repositories/common';
import { listTransactions } from '../../repositories/transactions';
import { TEXT, txListLabel } from '../format';
import { cb, inline, pagerRow } from '../keyboards';
import type { TelegramDeps } from '../transport';

const PAGE_SIZE = 5;
export type ListMode = 'tasks' | 'overdue';

/** Leaders and supervisors see overdue records across their scope; everyone else sees their own. */
function scopeWide(ctx: Ctx): boolean {
  return ctx.user.role === 'leader' || can(ctx.user, 'records.assign');
}

export async function sendTaskList(deps: TelegramDeps, ctx: Ctx, chatId: string, mode: ListMode, page = 1, editMessageId?: number): Promise<void> {
  const owner = mode === 'overdue' && scopeWide(ctx) ? undefined : String(ctx.user.id);
  const result = listTransactions(ctx, makeListQuery(ctx.today, { page, pageSize: PAGE_SIZE, owner, kpi: mode === 'overdue' ? 'overdue' : 'open' }));
  if (result.total === 0) {
    const text = mode === 'overdue' ? TEXT.noOverdue : TEXT.noTasks;
    if (editMessageId) await deps.transport.edit(chatId, editMessageId, text);
    else await deps.transport.send(chatId, text);
    return;
  }
  const pages = Math.ceil(result.total / PAGE_SIZE);
  const title =
    mode === 'overdue'
      ? `السجلات المتأخرة${owner ? ' المسندة إليك' : ' في نطاقك'}: ${result.total}`
      : `مهامك المفتوحة: ${result.total}`;
  const markup = inline([...result.rows.map((r) => [cb(txListLabel(deps, r), `tx:${r.id}`)]), pagerRow(`pg:${mode}`, page, pages)]);
  const text = pages > 1 ? `${title}\nصفحة ${page} من ${pages}` : title;
  if (editMessageId) await deps.transport.edit(chatId, editMessageId, text, markup);
  else await deps.transport.send(chatId, text, markup);
}
