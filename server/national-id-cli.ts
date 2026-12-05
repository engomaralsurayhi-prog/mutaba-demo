import { writeAudit } from './audit/audit';
import { nationalIdHash, normalizeNationalId } from './auth/session';
import { DEFAULT_DB_PATH, get, openDb, run } from './db/connection';

/**
 * Registers (or clears) a user's national ID from the server console — used to bootstrap the first
 * administrator in production mode, where the only way in is Nafath.
 *   npm run set-national-id -- <username> <national-id>
 *   npm run set-national-id -- <username> --clear
 */
const [username, value] = process.argv.slice(2);
if (!username || !value) {
  console.error('الاستخدام: npm run set-national-id -- <اسم الحساب> <رقم الهوية | --clear>');
  process.exit(1);
}
const db = openDb(DEFAULT_DB_PATH);
const user = get<{ id: number; name: string }>(db, 'SELECT id, name FROM users WHERE username = ?', [username]);
if (!user) {
  console.error(`لا يوجد مستخدم باسم الحساب «${username}».`);
  process.exit(1);
}
if (value === '--clear') {
  run(db, 'UPDATE users SET national_id_hash = NULL, national_id_last4 = NULL WHERE id = ?', [user.id]);
  writeAudit(db, null, { recordType: 'user', recordId: user.id, ref: username, action: 'update', after: { national_id_last4: null }, source: 'console' });
  console.log(`أُزيل ربط الهوية عن ${user.name}.`);
} else {
  const nid = normalizeNationalId(value);
  if (!nid) {
    console.error('رقم الهوية الوطنية أو الإقامة يجب أن يكون 10 أرقام ويبدأ بـ 1 أو 2.');
    process.exit(1);
  }
  const hash = nationalIdHash(nid);
  const other = get<{ id: number }>(db, 'SELECT id FROM users WHERE national_id_hash = ?', [hash]);
  if (other && other.id !== user.id) {
    console.error('رقم الهوية مرتبط بمستخدم آخر.');
    process.exit(1);
  }
  run(db, 'UPDATE users SET national_id_hash = ?, national_id_last4 = ? WHERE id = ?', [hash, nid.slice(-4), user.id]);
  writeAudit(db, null, { recordType: 'user', recordId: user.id, ref: username, action: 'update', after: { national_id_last4: nid.slice(-4) }, source: 'console' });
  console.log(`رُبط ${user.name} بالهوية المنتهية بـ ${nid.slice(-4)}.`);
}
db.close();
