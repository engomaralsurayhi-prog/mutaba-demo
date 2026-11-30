import type { Ctx } from '../repositories/common';
import { TEXT } from './format';
import { userMessage } from './handlers/common';
import { sendTaskList } from './handlers/lists';
import { handleNewCallback, handleNewText, startNewTask, type NewTaskData } from './handlers/newTask';
import { handleObsAction, handleObsText, sendObsList, showObsCard } from './handlers/observations';
import { handleStartCode, handleUnlink, sendHelp, sendMenu, sendWelcome } from './handlers/start';
import { handleStatusPick, handleTransferPick, handleTxAction, handleTxText, showTxCard } from './handlers/taskActions';
import { LABELS } from './keyboards';
import { telegramCtx } from './service';
import { clearSession, getSession } from './sessions';
import type { TelegramDeps, TelegramUpdate } from './transport';

/**
 * The single entry point for every Telegram update (production and tests).
 * The platform user is resolved from the linked chat only; every action then goes through the
 * scoped repository functions with that user's Ctx, so scopes, permissions and audit apply as on the web.
 */
export async function handleUpdate(deps: TelegramDeps, update: TelegramUpdate): Promise<void> {
  const callback = update.callback_query;
  if (callback && !callback.message) {
    // Inline-mode or too-old messages carry no chat: there is nothing we can authorise against.
    await deps.transport.answerCallback(callback.id, TEXT.notAllowed);
    return;
  }
  const chat = update.message?.chat ?? callback?.message?.chat;
  if (!chat || chat.type !== 'private') return; // groups and channels are ignored
  const chatId = String(chat.id);

  if (callback) {
    await dispatchCallback(deps, chatId, callback.id, callback.message?.message_id ?? 0, callback.data ?? '');
    return;
  }

  const text = update.message?.text?.trim();
  if (!text) return;

  const startMatch = /^\/start(?:@\w+)?(?:\s+(\S+))?$/.exec(text);
  if (startMatch?.[1]) {
    await handleStartCode(deps, chatId, startMatch[1], update.message?.from);
    return;
  }

  const ctx = telegramCtx(deps.db, chatId);
  if (!ctx) {
    await deps.transport.send(chatId, TEXT.notLinked);
    return;
  }

  try {
    await dispatchText(deps, ctx, chatId, text, !!startMatch);
  } catch (e) {
    await deps.transport.send(chatId, userMessage(e));
  }
}

async function dispatchText(deps: TelegramDeps, ctx: Ctx, chatId: string, text: string, isStart: boolean): Promise<void> {
  const command = text.startsWith('/') ? text.split(/\s+/)[0]!.replace(/@\w+$/, '').toLowerCase() : null;

  // Any command or main-menu button abandons an unfinished flow.
  const menuChoice = command ?? (Object.values(LABELS) as string[]).find((l) => l === text) ?? null;
  if (menuChoice || isStart) clearSession(deps, chatId);

  if (isStart) return sendWelcome(deps, ctx, chatId);
  switch (menuChoice) {
    case '/tasks':
    case LABELS.tasks:
      return sendTaskList(deps, ctx, chatId, 'tasks');
    case '/overdue':
    case LABELS.overdue:
      return sendTaskList(deps, ctx, chatId, 'overdue');
    case '/observations':
    case LABELS.observations:
      return sendObsList(deps, ctx, chatId);
    case '/new':
    case LABELS.newTask:
      return startNewTask(deps, ctx, chatId);
    case '/help':
    case LABELS.help:
      return sendHelp(deps, ctx, chatId);
    case '/menu':
      return sendMenu(deps, ctx, chatId);
    case '/unlink':
      return handleUnlink(deps, ctx, chatId);
    case '/cancel':
      await deps.transport.send(chatId, TEXT.cancelled);
      return;
    case null:
      break;
    default:
      await deps.transport.send(chatId, TEXT.unknown);
      return;
  }

  const session = getSession(deps, chatId, ctx.user.id);
  if (!session) {
    await deps.transport.send(chatId, TEXT.unknown);
    return;
  }
  switch (session.flow) {
    case 'new':
      return handleNewText(deps, ctx, chatId, session as typeof session & { data: NewTaskData }, text);
    case 'tx_reply':
    case 'tx_close':
      return handleTxText(deps, ctx, chatId, session as typeof session & { data: { id: number; messageId?: number } }, text);
    case 'obs_reply':
      return handleObsText(deps, ctx, chatId, session as typeof session & { data: { id: number; messageId?: number } }, text);
  }
}

const id = (v: string | undefined) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

async function dispatchCallback(deps: TelegramDeps, chatId: string, callbackId: string, messageId: number, data: string): Promise<void> {
  const ctx = telegramCtx(deps.db, chatId);
  if (!ctx) {
    await deps.transport.answerCallback(callbackId, TEXT.notLinked, true);
    return;
  }
  let toast: string | undefined;
  let alert = false;
  try {
    toast = await routeCallback(deps, ctx, chatId, messageId, data);
  } catch (e) {
    toast = userMessage(e);
    alert = true;
  }
  await deps.transport.answerCallback(callbackId, toast, alert || (toast !== undefined && toast.length > 40));
}

async function routeCallback(deps: TelegramDeps, ctx: Ctx, chatId: string, messageId: number, data: string): Promise<string | undefined> {
  const parts = data.split(':');
  const [kind, a, b] = parts;
  switch (kind) {
    case 'x': {
      clearSession(deps, chatId);
      await deps.transport.edit(chatId, messageId, TEXT.cancelled);
      return undefined;
    }
    case 'pg': {
      const page = id(b) ?? 1;
      if (a === 'tasks' || a === 'overdue') await sendTaskList(deps, ctx, chatId, a, page, messageId);
      else if (a === 'obs') await sendObsList(deps, ctx, chatId, page, messageId);
      else return TEXT.notAllowed;
      return undefined;
    }
    case 'tx': {
      const txId = id(a);
      if (!txId) return TEXT.notAllowed;
      await showTxCard(deps, ctx, chatId, txId, messageId);
      return undefined;
    }
    case 'ta': {
      const txId = id(a);
      if (!txId || !b) return TEXT.notAllowed;
      return handleTxAction(deps, ctx, chatId, messageId, txId, b);
    }
    case 'ts': {
      const txId = id(a);
      if (!txId || !b) return TEXT.notAllowed;
      return handleStatusPick(deps, ctx, chatId, messageId, txId, b);
    }
    case 'tt': {
      const txId = id(a);
      const ownerId = id(b);
      if (!txId || !ownerId) return TEXT.notAllowed;
      return handleTransferPick(deps, ctx, chatId, messageId, txId, ownerId);
    }
    case 'ob': {
      const obsId = id(a);
      if (!obsId) return TEXT.notAllowed;
      await showObsCard(deps, ctx, chatId, obsId, messageId);
      return undefined;
    }
    case 'oa': {
      const obsId = id(a);
      if (!obsId || !b) return TEXT.notAllowed;
      return handleObsAction(deps, ctx, chatId, messageId, obsId, b);
    }
    case 'nw': {
      const session = getSession<NewTaskData>(deps, chatId, ctx.user.id);
      return handleNewCallback(deps, ctx, chatId, messageId, session, parts.slice(1));
    }
    default:
      // Includes any forged/unknown action such as deliverable approval: there is no such handler.
      return TEXT.notAllowed;
  }
}
