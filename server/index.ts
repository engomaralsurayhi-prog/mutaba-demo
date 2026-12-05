import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from './app';
import { authMode } from './auth/session';
import { DEFAULT_DB_PATH, openDb, scalar } from './db/connection';
import { seed } from './db/seed';
import { auditHead } from './audit/chain';
import { securityEvent } from './security/events';
import { gateEnabled, ownerLinkForLog } from './security/gate';
import { scannerConfigured } from './security/scan';
import { missingProductionSecrets } from './security/secrets';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : 'true';
}

// .env is intentionally consumed only by Node's environment loader; secrets never enter logs or API responses.
if (existsSync(resolve(process.cwd(), '.env'))) process.loadEnvFile(resolve(process.cwd(), '.env'));
const port = Number(arg('port') ?? process.env.PORT ?? 3001);
const serveStatic = arg('static') === 'true';
const staticDir = resolve(process.cwd(), 'dist', 'client');

// Production: refuse to start without the keys from the secrets vault (security review H4). Names only, never values.
if (authMode() === 'production') {
  const missing = missingProductionSecrets();
  if (missing.length) {
    console.error(`لا يمكن التشغيل في وضع الإنتاج: المفاتيح التالية غير موجودة أو أقصر من 32 حرفاً: ${missing.join('، ')}`);
    process.exit(1);
  }
  if (!scannerConfigured()) console.warn('تنبيه: لم يُضبط فحص الملفات (MUTABA_CLAMAV_HOST) — سيُرفض رفع المرفقات حتى يُضبط.');
}

const db = openDb(DEFAULT_DB_PATH);
if (scalar(db, 'SELECT COUNT(*) FROM users') === 0) {
  console.log('قاعدة البيانات فارغة — يجري تحميل البيانات التجريبية…');
  seed(db);
}

if (serveStatic && !existsSync(staticDir)) {
  console.warn('لم يُعثر على الواجهة المبنية في dist/client — شغّل npm run build أولاً.');
}

// HTTPS-only cookies + HSTS: always in production mode, or when MUTABA_SECURE=1 (e.g. the demo on Render, which is HTTPS).
const secureCookie = authMode() === 'production' || process.env.MUTABA_SECURE === '1';
// Audit anchors (security review M5): the newest link of the audit chain goes to the security event log at
// start-up and every hour, so removing rows from the end of the log is detectable from outside this server.
const anchor = () => {
  const head = auditHead(db);
  securityEvent({ action: 'audit_anchor', category: 'database', outcome: 'success', detail: head ? { last_id: head.id, hash: head.hash } : { last_id: null } });
};
anchor();
setInterval(anchor, 60 * 60_000).unref();

const app = createApp(db, { staticDir: serveStatic ? staticDir : undefined, secureCookie });
console.log(
  authMode() === 'production'
    ? 'وضع التشغيل: إنتاج — الدخول التجريبي معطّل، والدخول عبر نفاذ فقط.'
    : 'وضع التشغيل: تجريبي — الدخول بلا كلمة مرور. لا تستخدم هذا الوضع مع بيانات حقيقية.',
);
if (gateEnabled()) {
  // Only the hosting account can read the server log: the owner link goes there and nowhere else.
  console.log('نسخة العرض مغلقة بالدعوات. رابط المالك (صالح 30 يوماً، يفتح صفحة إصدار الدعوات /access/admin):');
  console.log(ownerLinkForLog());
}
const server = app.listen(port, () => {
  console.log(`منصة «متابعة» تعمل على http://localhost:${port}${serveStatic ? '' : ' (واجهة برمجية فقط — الواجهة عبر Vite على 5173)'}`);
});

let stopBot: (() => Promise<void>) | undefined;
let stopping = false;
async function shutdown() {
  if (stopping) return; stopping = true;
  try { await stopBot?.(); } finally { server.close(() => { db.close(); }); }
}
process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });
const telegramToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
// Production: Telegram stays off unless the organization approved it explicitly (security review M3).
const telegramAllowed = authMode() !== 'production' || process.env.MUTABA_TELEGRAM_ALLOWED === '1';
if (telegramToken && !telegramAllowed) {
  console.warn('بوت تليجرام معطّل في وضع الإنتاج. لتفعيله بعد موافقة الجهة: MUTABA_TELEGRAM_ALLOWED=1 (الرسائل مختصرة دائماً في هذا الوضع).');
} else if (telegramToken) {
  import('./telegram/bot')
    .then(({ startTelegram }) => startTelegram(db, telegramToken))
    .then((stop) => {
      stopBot = stop;
    })
    .catch((error: { error_code?: number }) => {
      // Never print the error object itself: it can contain the request URL, which includes the token.
      if (error?.error_code === 401 || error?.error_code === 404) console.error('تعذر تشغيل بوت تليجرام: الرمز غير صحيح. راجع TELEGRAM_BOT_TOKEN في ملف .env');
      else console.error('تعذر تشغيل بوت تليجرام. تحقق من الرمز والاتصال بالإنترنت. المنصة تعمل بدون البوت.');
    });
} else {
  console.log('بوت تليجرام غير مُعدّ (TELEGRAM_BOT_TOKEN فارغ) — المنصة تعمل بدونه.');
}
