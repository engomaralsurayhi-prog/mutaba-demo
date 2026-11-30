import { Bot, GrammyError } from 'grammy';
import { run, type DB } from '../db/connection';
import { startDigestScheduler } from './digest';
import { handleUpdate } from './dispatcher';
import { startOutboxWorker } from './outbox';
import { depsFromEnv, type TelegramTransport, type TelegramUpdate } from './transport';

/** Production adapter: grammy long polling → the shared dispatcher. No business logic here. */

export function grammyTransport(bot: Bot): TelegramTransport {
  return {
    async send(chatId, text, markup) {
      const m = await bot.api.sendMessage(Number(chatId), text, markup ? { reply_markup: markup as never } : {});
      return { message_id: m.message_id };
    },
    async edit(chatId, messageId, text, markup) {
      try {
        await bot.api.editMessageText(Number(chatId), messageId, text, markup ? { reply_markup: markup as never } : {});
      } catch (e) {
        // Pressing «تحديث» on an unchanged card is not an error.
        if (!(e instanceof GrammyError && /message is not modified/i.test(e.description))) throw e;
      }
    },
    async answerCallback(callbackId, text, alert) {
      await bot.api.answerCallbackQuery(callbackId, text ? { text, show_alert: !!alert } : {});
    },
  };
}

const COMMANDS = [
  { command: 'tasks', description: 'مهامي المفتوحة' },
  { command: 'overdue', description: 'السجلات المتأخرة' },
  { command: 'observations', description: 'ملاحظاتي' },
  { command: 'new', description: 'مهمة جديدة (للمشرف)' },
  { command: 'menu', description: 'القائمة الرئيسية' },
  { command: 'help', description: 'المساعدة' },
  { command: 'unlink', description: 'إلغاء ربط الحساب' },
];

/** Starts polling, the outbox worker and the digest scheduler. Returns a stop function. */
export async function startTelegram(db: DB, token: string): Promise<() => Promise<void>> {
  const bot = new Bot(token);
  const deps = depsFromEnv(db, grammyTransport(bot));

  bot.on(['message:text', 'callback_query:data'], (ctx) => handleUpdate(deps, ctx.update as unknown as TelegramUpdate));
  bot.catch((err) => {
    const e = err.error;
    console.error('Telegram update failed:', e instanceof GrammyError ? e.description : e instanceof Error ? e.message : 'unknown error');
  });

  const me = await bot.api.getMe(); // throws on an invalid token
  run(db, `INSERT INTO telegram_state (key, value) VALUES ('bot_username', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [me.username ?? '']);
  await bot.api.setMyCommands(COMMANDS);

  bot
    .start({ onStart: () => console.log(`بوت تليجرام يعمل: @${me.username}`) })
    .catch((e) => {
      if (e instanceof GrammyError && e.error_code === 409) console.error('تعارض في تليجرام: نسخة أخرى من البوت تعمل بنفس الرمز.');
      else console.error('توقف بوت تليجرام:', e instanceof Error ? e.message : 'unknown error');
    });

  const stopOutbox = startOutboxWorker(deps);
  const stopDigest = startDigestScheduler(deps);
  return async () => {
    stopDigest();
    stopOutbox();
    await bot.stop();
  };
}
