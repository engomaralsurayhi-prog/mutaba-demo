import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createBackup, restoreBackup, verifyBackup } from './backup';
import { writeAudit } from './audit/audit';
import { DATA_DIR, DEFAULT_DB_PATH, openDb } from './db/connection';
import { UPLOAD_DIR } from './repositories/attachments';

// Usage:
//   npm run backup                       → new encrypted backup in MUTABA_BACKUP_DIR (default data/backups)
//   npm run backup -- verify <file>      → restore test in a temporary folder; live data untouched
//   npm run backup -- restore <file> --yes   → replace live data (stop the server first)
if (existsSync(resolve(process.cwd(), '.env'))) process.loadEnvFile(resolve(process.cwd(), '.env'));
const [cmd = 'create', file] = process.argv.slice(2).filter((a) => a !== '--yes');
const outDir = process.env.MUTABA_BACKUP_DIR ? resolve(process.env.MUTABA_BACKUP_DIR) : resolve(DATA_DIR, 'backups');
const keep = Number(process.env.MUTABA_BACKUP_KEEP) || 14;

function audit(action: string, after: Record<string, unknown>) {
  const db = openDb(DEFAULT_DB_PATH);
  writeAudit(db, null, { recordType: 'security', recordId: null, action, after, source: 'backup' });
  db.close();
}

function printReport(r: ReturnType<typeof verifyBackup>) {
  console.log(`تاريخ النسخة: ${r.created_at}`);
  for (const [t, n] of Object.entries(r.counts)) console.log(`  ${t.padEnd(14)} ${n}`);
  console.log(`  المرفقات      ${r.uploads}`);
  console.log(r.ok ? 'النتيجة: سليمة ✓' : `النتيجة: غير سليمة ✗\n  ${r.problems.join('\n  ')}`);
}

try {
  if (cmd === 'create') {
    const r = await createBackup({ dbPath: DEFAULT_DB_PATH, uploadDir: UPLOAD_DIR, outDir, keep });
    audit('backup_created', { file: r.file.split(/[\\/]/).pop(), entries: r.entries, bytes: r.bytes });
    console.log(`تم إنشاء نسخة احتياطية مشفّرة: ${r.file} (${(r.bytes / 1024).toFixed(0)} ك.ب، ${r.entries} ملف). يُحتفظ بآخر ${keep} نسخة.`);
    console.log('انقل النسخة إلى موقع آخر غير هذا الخادم (حسب سياسة النسخ الاحتياطي في الجهة).');
  } else if (cmd === 'verify' && file) {
    const r = verifyBackup(resolve(file));
    printReport(r);
    process.exit(r.ok ? 0 : 2);
  } else if (cmd === 'restore' && file) {
    if (!process.argv.includes('--yes')) {
      console.error('الاستعادة تستبدل البيانات الحالية (مع الاحتفاظ بنسخة منها بجانبها). أوقف الخادم ثم أعد الأمر مع --yes');
      process.exit(1);
    }
    const r = restoreBackup(resolve(file), DEFAULT_DB_PATH, UPLOAD_DIR);
    printReport(r);
    audit('backup_restored', { file: resolve(file).split(/[\\/]/).pop(), created_at: r.created_at });
    console.log('تمت الاستعادة. شغّل الخادم من جديد.');
  } else {
    console.error('الاستخدام: npm run backup [-- verify <ملف> | -- restore <ملف> --yes]');
    process.exit(1);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : 'تعذر تنفيذ العملية');
  process.exit(1);
}
