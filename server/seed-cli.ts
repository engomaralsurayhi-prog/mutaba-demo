import { existsSync, rmSync } from 'node:fs';
import { DEFAULT_DB_PATH, openDb, scalar } from './db/connection';
import { seed } from './db/seed';
import { UPLOAD_DIR } from './repositories/attachments';

// Reset = remove the database file (the audit log is append-only, so it cannot be truncated in place).
for (const f of [DEFAULT_DB_PATH, `${DEFAULT_DB_PATH}-wal`, `${DEFAULT_DB_PATH}-shm`]) {
  try {
    if (existsSync(f)) rmSync(f);
  } catch {
    console.error(`تعذر حذف ${f} — أوقف الخادم ثم أعد المحاولة.`);
    process.exit(1);
  }
}
if (existsSync(UPLOAD_DIR)) rmSync(UPLOAD_DIR, { recursive: true, force: true });

const db = openDb(DEFAULT_DB_PATH);
const started = Date.now();
seed(db);
const tables = ['users', 'transactions', 'meeting_decisions', 'deliverables', 'deliverable_versions', 'employees', 'attendance', 'justifications', 'vacancies', 'observations', 'facts', 'audit_log'];
console.log('تم تحميل البيانات التجريبية:');
for (const t of tables) console.log(`  ${t.padEnd(22)} ${scalar(db, `SELECT COUNT(*) FROM ${t}`)}`);
console.log(`المدة: ${Date.now() - started} ms`);
db.close();
