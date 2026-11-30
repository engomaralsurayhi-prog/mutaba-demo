import { ROLE_LABELS } from '../../../shared/domain';
import { can, type AuthUser } from '../../auth/session';
import type { Ctx } from '../../repositories/common';
import { TEXT } from '../format';
import { mainKeyboard } from '../keyboards';
import { CHAT_TAKEN, consumeLinkCode, unlinkTelegram } from '../service';
import { clearSession } from '../sessions';
import type { TelegramDeps, TelegramFrom } from '../transport';

export async function handleStartCode(deps: TelegramDeps, chatId: string, code: string, from?: TelegramFrom): Promise<void> {
  let user: AuthUser;
  try {
    user = consumeLinkCode(deps.db, code, chatId, from?.username, from?.first_name);
  } catch (e) {
    // Only the "chat already linked" case gets a specific hint; everything else stays generic.
    await deps.transport.send(chatId, e instanceof Error && e.message === CHAT_TAKEN ? CHAT_TAKEN : TEXT.linkFailed);
    return;
  }
  await deps.transport.send(
    chatId,
    `تم ربط حسابك: ${user.name} — ${ROLE_LABELS[user.role]}\nستصلك هنا المهام والتنبيهات. أرسل /help لعرض الأوامر.`,
    mainKeyboard(can(user, 'records.assign')),
  );
}

export async function sendWelcome(deps: TelegramDeps, ctx: Ctx, chatId: string): Promise<void> {
  await deps.transport.send(chatId, `مرحباً ${ctx.user.name} — ${ROLE_LABELS[ctx.user.role]}`, mainKeyboard(can(ctx.user, 'records.assign')));
}

export async function sendMenu(deps: TelegramDeps, ctx: Ctx, chatId: string): Promise<void> {
  await deps.transport.send(chatId, TEXT.menu, mainKeyboard(can(ctx.user, 'records.assign')));
}

export async function sendHelp(deps: TelegramDeps, ctx: Ctx, chatId: string): Promise<void> {
  await deps.transport.send(chatId, TEXT.help, mainKeyboard(can(ctx.user, 'records.assign')));
}

export async function handleUnlink(deps: TelegramDeps, ctx: Ctx, chatId: string): Promise<void> {
  clearSession(deps, chatId);
  unlinkTelegram(deps.db, ctx.user.id, ctx.user, 'telegram');
  await deps.transport.send(chatId, TEXT.unlinked);
}
