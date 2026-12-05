import { issueInvite } from './auth/credentials';
import { DEFAULT_DB_PATH, get, openDb } from './db/connection';

/**
 * Issues an invitation from the server console — used to bootstrap the first administrator, who then
 * invites everyone else from the admin page.
 *   npm run invite -- <username> [base-url]
 * Prints the invitation link once; only its hash is stored.
 */
const [username, base = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:4173'] = process.argv.slice(2);
if (!username) {
  console.error('الاستخدام: npm run invite -- <اسم الحساب> [عنوان المنصة]');
  process.exit(1);
}
const db = openDb(DEFAULT_DB_PATH);
const user = get<{ id: number; name: string }>(db, 'SELECT id, name FROM users WHERE username = ?', [username]);
if (!user) {
  console.error(`لا يوجد مستخدم باسم الحساب «${username}».`);
  process.exit(1);
}
try {
  const { token, expires_at } = issueInvite(db, null, user.id);
  console.log(`دعوة ${user.name} (تنتهي ${expires_at}):`);
  console.log(`${base.replace(/\/$/, '')}/invite#${token}`);
  console.log('أرسل الرابط للمستخدم بقناة آمنة. يُستخدم مرة واحدة.');
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
