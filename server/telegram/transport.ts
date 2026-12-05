import { authMode } from '../auth/session';
import type { DB } from '../db/connection';

/**
 * Telegram-agnostic types. Business logic only ever talks to `TelegramTransport`, so the whole bot can be
 * exercised in tests with `FakeTelegramTransport`; grammy is only the production adapter (see bot.ts).
 */

export type InlineButton = { text: string; callback_data: string } | { text: string; url: string };
export interface InlineKeyboardMarkup {
  inline_keyboard: InlineButton[][];
}
export interface ReplyKeyboardMarkup {
  keyboard: { text: string }[][];
  resize_keyboard: true;
  is_persistent: true;
}
export type Markup = InlineKeyboardMarkup | ReplyKeyboardMarkup;

export interface TelegramTransport {
  send(chatId: string, text: string, markup?: Markup): Promise<{ message_id: number }>;
  edit(chatId: string, messageId: number, text: string, markup?: InlineKeyboardMarkup): Promise<void>;
  answerCallback(callbackId: string, text?: string, alert?: boolean): Promise<void>;
}

export interface TelegramChat {
  id: number | string;
  type: string;
}
export interface TelegramFrom {
  id?: number;
  username?: string;
  first_name?: string;
}
export interface TelegramUpdate {
  message?: { message_id: number; text?: string; chat: TelegramChat; from?: TelegramFrom };
  callback_query?: { id: string; data?: string; from?: TelegramFrom; message?: { message_id: number; chat: TelegramChat } };
}

export type DetailLevel = 'full' | 'minimal';

export interface TelegramDeps {
  db: DB;
  transport: TelegramTransport;
  now: () => Date;
  /** Base URL of the platform, used for «فتح في المنصة». */
  publicUrl: string;
  /** `minimal` never puts free text (subjects, notes, replies) into Telegram messages. */
  detail: DetailLevel;
}

export function depsFromEnv(db: DB, transport: TelegramTransport, now: () => Date = () => new Date()): TelegramDeps {
  return {
    db,
    transport,
    now,
    publicUrl: (process.env.PUBLIC_URL ?? 'http://localhost:4173').replace(/\/+$/, ''),
    // Production: always minimal — no subjects, notes or replies leave for Telegram's servers (security review M3).
    detail: authMode() === 'production' || process.env.TELEGRAM_DETAIL === 'minimal' ? 'minimal' : 'full',
  };
}

export interface SentMessage {
  chatId: string;
  text: string;
  markup?: Markup;
  messageId: number;
  edited?: boolean;
}

/** In-memory transport for tests: records everything the bot would have sent. */
export class FakeTelegramTransport implements TelegramTransport {
  readonly sent: SentMessage[] = [];
  readonly callbacks: { callbackId: string; text?: string; alert?: boolean }[] = [];
  private nextId = 1;

  async send(chatId: string, text: string, markup?: Markup) {
    const messageId = this.nextId++;
    this.sent.push({ chatId, text, markup, messageId });
    return { message_id: messageId };
  }

  async edit(chatId: string, messageId: number, text: string, markup?: InlineKeyboardMarkup) {
    this.sent.push({ chatId, text, markup, messageId, edited: true });
  }

  async answerCallback(callbackId: string, text?: string, alert?: boolean) {
    this.callbacks.push({ callbackId, text, alert });
  }

  last(): SentMessage | undefined {
    return this.sent.at(-1);
  }

  /** All callback_data values offered in the last message. */
  lastButtons(): string[] {
    const m = this.last()?.markup;
    if (!m || !('inline_keyboard' in m)) return [];
    return m.inline_keyboard.flat().flatMap((b) => ('callback_data' in b ? [b.callback_data] : []));
  }
}
