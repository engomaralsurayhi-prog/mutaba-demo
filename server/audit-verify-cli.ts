import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { verifyAuditChain } from './audit/chain';
import { DEFAULT_DB_PATH, openDb } from './db/connection';
import { securityEvent } from './security/events';

// npm run audit:verify — checks every link of the audit chain. Exit code 0 = intact, 2 = broken.
if (existsSync(resolve(process.cwd(), '.env'))) process.loadEnvFile(resolve(process.cwd(), '.env'));
const db = openDb(DEFAULT_DB_PATH);
const r = verifyAuditChain(db);
db.close();
const reasons = { content_changed: 'محتوى السطر تغيّر', link_broken: 'سطر محذوف أو مُدرج قبله', missing_hash: 'سطر بلا بصمة' };
console.log(`عدد سطور سجل التدقيق: ${r.total}`);
console.log(`سطور تم التحقق منها: ${r.checked}`);
if (r.unchained) console.log(`سطور قديمة قبل تفعيل السلسلة (غير مشمولة): ${r.unchained}`);
if (r.ok) {
  console.log(`النتيجة: السجل سليم ✓ — آخر سطر ${r.lastId}، بصمته ${r.lastHash?.slice(0, 16)}…`);
  console.log('قارن آخر سطر وبصمته بآخر «audit_anchor» في نظام المراقبة لاكتشاف أي حذف من نهاية السجل.');
} else {
  console.log(`النتيجة: السجل غير سليم ✗ — أول خلل عند السطر ${r.brokenAt!.id}: ${reasons[r.brokenAt!.reason]}`);
}
securityEvent({ action: 'audit_verified', category: 'database', outcome: r.ok ? 'success' : 'failure', detail: { checked: r.checked, broken_at: r.brokenAt?.id ?? null, reason: r.brokenAt?.reason ?? null } });
process.exit(r.ok ? 0 : 2);
