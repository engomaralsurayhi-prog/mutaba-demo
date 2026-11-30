import { makeListQuery, type Ctx } from '../../repositories/common';
import { getObservation, listObservations, observationAction, obsPermissions } from '../../repositories/observations';
import { obsCard, obsListLabel, recordUrl, TEXT } from '../format';
import { cancelRow, cb, inline, obsActionsKeyboard, pagerRow } from '../keyboards';
import { clearSession, setSession, type Session } from '../sessions';
import type { TelegramDeps } from '../transport';

const PAGE_SIZE = 5;

export function obsMessage(deps: TelegramDeps, ctx: Ctx, id: number, header?: string) {
  const r = getObservation(ctx, id); // scoped
  return { row: r, text: obsCard(deps, r, header), markup: obsActionsKeyboard(r, obsPermissions(ctx, r).reply, recordUrl(deps, 'observations', r.id)) };
}

export async function sendObsList(deps: TelegramDeps, ctx: Ctx, chatId: string, page = 1, editMessageId?: number): Promise<void> {
  const result = listObservations(ctx, makeListQuery(ctx.today, { page, pageSize: PAGE_SIZE, owner: String(ctx.user.id), kpi: 'open' }));
  if (result.total === 0) {
    if (editMessageId) await deps.transport.edit(chatId, editMessageId, TEXT.noObservations);
    else await deps.transport.send(chatId, TEXT.noObservations);
    return;
  }
  const pages = Math.ceil(result.total / PAGE_SIZE);
  const text = `ملاحظاتك المفتوحة: ${result.total}${pages > 1 ? `\nصفحة ${page} من ${pages}` : ''}`;
  const markup = inline([...result.rows.map((r) => [cb(obsListLabel(deps, r), `ob:${r.id}`)]), pagerRow('pg:obs', page, pages)]);
  if (editMessageId) await deps.transport.edit(chatId, editMessageId, text, markup);
  else await deps.transport.send(chatId, text, markup);
}

export async function showObsCard(deps: TelegramDeps, ctx: Ctx, chatId: string, id: number, editMessageId?: number): Promise<void> {
  const m = obsMessage(deps, ctx, id);
  if (editMessageId) await deps.transport.edit(chatId, editMessageId, m.text, m.markup);
  else await deps.transport.send(chatId, m.text, m.markup);
}

/** Only the corrective-action reply is available here; verification and closing stay on the web. */
export async function handleObsAction(deps: TelegramDeps, ctx: Ctx, chatId: string, messageId: number, id: number, action: string): Promise<string | undefined> {
  const r = getObservation(ctx, id);
  if (action !== 'reply' || !obsPermissions(ctx, r).reply) return TEXT.notAllowed;
  setSession(deps, chatId, ctx.user.id, 'obs_reply', { id, messageId });
  await deps.transport.send(chatId, TEXT.askObsReply, inline([cancelRow()]));
  return undefined;
}

export async function handleObsText(deps: TelegramDeps, ctx: Ctx, chatId: string, session: Session<{ id: number; messageId?: number }>, text: string): Promise<void> {
  const body = text.trim();
  if (!body) {
    await deps.transport.send(chatId, TEXT.emptyText, inline([cancelRow()]));
    return;
  }
  observationAction(ctx, session.data.id, 'reply', { reply: body.slice(0, 4000) });
  clearSession(deps, chatId);
  await deps.transport.send(chatId, TEXT.obsReplied);
  if (session.data.messageId) await showObsCard(deps, ctx, chatId, session.data.id, session.data.messageId);
}
