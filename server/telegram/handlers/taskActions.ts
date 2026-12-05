import { TX_STATUSES, type TxStatus } from '../../../shared/domain';
import type { Ctx } from '../../repositories/common';
import { getTransaction, transactionAction, txPermissions } from '../../repositories/transactions';
import { recordUrl, TEXT, txCard } from '../format';
import { cancelRow, cb, inline, statusKeyboard, txActionsKeyboard } from '../keyboards';
import { clearSession, setSession, type Session } from '../sessions';
import type { TelegramDeps } from '../transport';
import { assigneesForSite, shortName } from './common';

export function txMessage(deps: TelegramDeps, ctx: Ctx, id: number, header?: string) {
  const r = getTransaction(ctx, id); // scoped: throws 404 outside the user's scope
  return { row: r, text: txCard(deps, r, header), markup: txActionsKeyboard(r, txPermissions(ctx, r), recordUrl(deps, 'transactions', r.id)) };
}

export async function showTxCard(deps: TelegramDeps, ctx: Ctx, chatId: string, id: number, editMessageId?: number, header?: string): Promise<void> {
  const m = txMessage(deps, ctx, id, header);
  if (editMessageId) await deps.transport.edit(chatId, editMessageId, m.text, m.markup);
  else await deps.transport.send(chatId, m.text, m.markup);
}

/** Returns the callback toast text. Every branch re-checks permissions through the repository. */
export async function handleTxAction(deps: TelegramDeps, ctx: Ctx, chatId: string, messageId: number, id: number, action: string): Promise<string | undefined> {
  const r = getTransaction(ctx, id);
  const p = txPermissions(ctx, r);
  switch (action) {
    case 'reply':
    case 'close': {
      if (!(action === 'reply' ? p.reply : p.close)) return TEXT.notAllowed;
      setSession(deps, chatId, ctx.user.id, action === 'reply' ? 'tx_reply' : 'tx_close', { id, messageId });
      await deps.transport.send(chatId, action === 'reply' ? TEXT.askReply : TEXT.askOutcome, inline([cancelRow()]));
      return undefined;
    }
    case 'status': {
      if (!p.updateStatus) return TEXT.notAllowed;
      await deps.transport.edit(chatId, messageId, `${txCard(deps, r)}\n\n${TEXT.askStatus}`, statusKeyboard(r));
      return undefined;
    }
    case 'transfer': {
      if (!p.assign) return TEXT.notAllowed;
      const people = assigneesForSite(deps.db, r.site_id, r.owner_id, r.department_id, r.org_unit_id).slice(0, 30);
      if (!people.length) return 'لا يوجد مستخدم آخر متاح لهذا الموقع.';
      const markup = inline([...people.map((u) => [cb(shortName(u.name), `tt:${id}:${u.id}`)]), [cb('رجوع', `tx:${id}`)]]);
      await deps.transport.edit(chatId, messageId, `${txCard(deps, r)}\n\n${TEXT.askTransfer}`, markup);
      return undefined;
    }
    default:
      return TEXT.notAllowed;
  }
}

export async function handleStatusPick(deps: TelegramDeps, ctx: Ctx, chatId: string, messageId: number, id: number, status: string): Promise<string> {
  if (!(TX_STATUSES as readonly string[]).includes(status) || status === 'completed') return TEXT.notAllowed;
  transactionAction(ctx, id, 'status', { status: status as TxStatus });
  await showTxCard(deps, ctx, chatId, id, messageId);
  return TEXT.statusChanged;
}

export async function handleTransferPick(deps: TelegramDeps, ctx: Ctx, chatId: string, messageId: number, id: number, ownerId: number): Promise<string> {
  const r = getTransaction(ctx, id);
  if (!txPermissions(ctx, r).assign) return TEXT.notAllowed;
  if (!assigneesForSite(deps.db, r.site_id, null, r.department_id, r.org_unit_id).some((u) => u.id === ownerId)) return 'المستخدم المختار غير متاح لهذا الموقع.';
  transactionAction(ctx, id, 'transfer', { owner_id: ownerId });
  await showTxCard(deps, ctx, chatId, id, messageId);
  return TEXT.transferred;
}

export async function handleTxText(deps: TelegramDeps, ctx: Ctx, chatId: string, session: Session<{ id: number; messageId?: number }>, text: string): Promise<void> {
  const body = text.trim();
  if (!body) {
    await deps.transport.send(chatId, TEXT.emptyText, inline([cancelRow()]));
    return;
  }
  const { id, messageId } = session.data;
  if (session.flow === 'tx_reply') transactionAction(ctx, id, 'reply', { body: body.slice(0, 4000) });
  else transactionAction(ctx, id, 'close', { outcome: body.slice(0, 4000) });
  clearSession(deps, chatId);
  await deps.transport.send(chatId, session.flow === 'tx_reply' ? TEXT.replied : TEXT.closed);
  if (messageId) await showTxCard(deps, ctx, chatId, id, messageId);
}
