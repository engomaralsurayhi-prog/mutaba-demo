import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { writeAudit } from '../audit/audit';
import { get, run, tx, type DB } from '../db/connection';
import { badRequest, HttpError, notFound } from '../lib/http';
import { decrypt, encrypt, subKey } from '../security/secrets';
import { dummyHash, hashPassword, passwordProblem, verifyPassword } from './password';
import { createSession, loadAuthUser, revokeUserSessions, type AuthUser, type SessionOptions } from './session';
import { newTotpSecret, otpauthUri, verifyTotp } from './totp';

/**
 * Invitation accounts (interim sign-in until Nafath): only the platform administrator can let someone in.
 * 1. The administrator issues a one-time invitation for an existing, active user (expires in 72 h).
 * 2. The invitee opens it, links an authenticator app and chooses a password.
 * 3. Sign-in then needs all three: account name, password and the app's current 6-digit code.
 * There is no self-registration and no "forgot password": a new invitation is the reset.
 */
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const now = () => new Date();
const inviteHours = () => Number(process.env.MUTABA_INVITE_HOURS) || 72;
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

const totpKey = () => subKey('MUTABA_FILE_KEY', 'totp');
const sealTotp = (userId: number, secret: string) => encrypt(totpKey(), Buffer.from(secret), `totp:${userId}`).toString('base64');
const openTotp = (userId: number, sealed: string) => decrypt(totpKey(), Buffer.from(sealed, 'base64'), `totp:${userId}`).toString();

interface InviteRow {
  id: number;
  user_id: number;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  pending_totp: string | null;
}

/** Administrator: issues a new invitation (any earlier open invitation for the user is revoked). */
/** `admin` null = issued from the server console (bootstrapping the first administrator). */
export function issueInvite(db: DB, admin: AuthUser | null, userId: number): { token: string; expires_at: string } {
  const u = get<{ id: number; username: string; active: number }>(db, 'SELECT id, username, active FROM users WHERE id = ?', [userId]);
  if (!u) throw notFound();
  if (!u.active) throw badRequest('لا يمكن دعوة مستخدم معطّل — فعّله أولاً');
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + inviteHours() * 3600_000).toISOString();
  tx(db, () => {
    run(db, 'UPDATE invites SET revoked_at = ? WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL', [now().toISOString(), userId]);
    run(db, 'INSERT INTO invites (token_hash, user_id, created_by, created_at, expires_at) VALUES (?,?,?,?,?)', [sha256(token), userId, admin?.id ?? null, now().toISOString(), expires]);
    writeAudit(db, admin, { recordType: 'user', recordId: userId, ref: u.username, action: 'invite_issued', after: { expires_at: expires }, source: admin ? 'admin' : 'console' });
  });
  return { token, expires_at: expires };
}

function openInvite(db: DB, token: string): InviteRow & { name: string; username: string } {
  const row = typeof token === 'string' && token.length >= 40
    ? get<InviteRow & { name: string; username: string; active: number }>(
        db,
        'SELECT i.id, i.user_id, i.expires_at, i.used_at, i.revoked_at, i.pending_totp, u.name, u.username, u.active FROM invites i JOIN users u ON u.id = i.user_id WHERE i.token_hash = ?',
        [sha256(token)],
      )
    : undefined;
  // One message for every failure: an outsider learns nothing about which invitations exist.
  if (!row || row.used_at || row.revoked_at || !row.active || row.expires_at <= now().toISOString()) throw new HttpError(404, 'الدعوة غير صالحة أو منتهية — اطلب دعوة جديدة من مدير المنصة');
  return row;
}

export function inspectInvite(db: DB, token: string) {
  const i = openInvite(db, token);
  return { name: i.name, username: i.username, expires_at: i.expires_at };
}

/** Step 2a: a fresh authenticator secret for this invitation (shown once as a QR code). */
export function startInvite(db: DB, token: string) {
  const i = openInvite(db, token);
  const secret = newTotpSecret();
  run(db, 'UPDATE invites SET pending_totp = ? WHERE id = ?', [sealTotp(i.user_id, secret), i.id]);
  return { otpauth: otpauthUri(secret, i.username), secret };
}

/** Step 2b: confirms the app works and sets the password; signs the user in. */
export async function completeInvite(db: DB, req: Request, res: Response, token: string, password: string, code: string, opts: SessionOptions) {
  const i = openInvite(db, token);
  if (!i.pending_totp) throw badRequest('ابدأ بربط تطبيق المصادقة أولاً');
  const problem = passwordProblem(String(password ?? ''), i.username);
  if (problem) throw badRequest(problem, { field: 'password' });
  const secret = openTotp(i.user_id, i.pending_totp);
  const step = verifyTotp(secret, String(code ?? '').trim());
  if (step === null) throw badRequest('رمز التطبيق غير صحيح — تأكد من الوقت في جوالك وأعد المحاولة', { field: 'code' });
  const hash = await hashPassword(password);
  const t = now().toISOString();
  tx(db, () => {
    openInvite(db, token); // still valid after the await (not used or revoked meanwhile)
    run(db, 'DELETE FROM credentials WHERE user_id = ?', [i.user_id]);
    run(db, 'INSERT INTO credentials (user_id, password_hash, totp_secret, totp_last_step, created_at, updated_at) VALUES (?,?,?,?,?,?)', [i.user_id, hash, sealTotp(i.user_id, secret), step, t, t]);
    run(db, 'UPDATE invites SET used_at = ?, pending_totp = NULL WHERE id = ?', [t, i.id]);
  });
  revokeUserSessions(db, i.user_id, 'credentials_reset');
  const user = loadAuthUser(db, i.user_id)!;
  writeAudit(db, user, { recordType: 'user', recordId: i.user_id, ref: i.username, action: 'invite_accepted', after: { ip: req.ip ?? null }, source: 'invite' });
  createSession(db, req, res, user, 'password', opts);
  return user;
}

interface CredRow {
  user_id: number;
  password_hash: string;
  totp_secret: string;
  totp_last_step: number;
  failed_count: number;
  locked_until: string | null;
}

export class SignInError extends HttpError {
  constructor(public reason: string, message = 'بيانات الدخول غير صحيحة') {
    super(401, message);
  }
}

/** Account name + password + authenticator code. Every failure answers the same way. */
export async function passwordSignIn(db: DB, req: Request, res: Response, input: { username?: unknown; password?: unknown; code?: unknown }, opts: SessionOptions): Promise<AuthUser> {
  const username = String(input.username ?? '').trim().toLowerCase();
  const password = String(input.password ?? '');
  const code = String(input.code ?? '').trim();
  const row = username
    ? get<CredRow & { active: number }>(db, 'SELECT c.*, u.active FROM credentials c JOIN users u ON u.id = c.user_id WHERE lower(u.username) = ?', [username])
    : undefined;
  if (!row) {
    await verifyPassword(password, await dummyHash()); // same work as a real check
    throw new SignInError('unknown_user');
  }
  if (row.locked_until && row.locked_until > now().toISOString()) throw new SignInError('account_locked', `تم إيقاف هذا الحساب مؤقتاً بعد محاولات فاشلة — حاول بعد ${LOCK_MINUTES} دقيقة أو تواصل مع مدير المنصة`);
  const passOk = await verifyPassword(password, row.password_hash);
  const step = passOk ? verifyTotp(openTotp(row.user_id, row.totp_secret), code, row.totp_last_step) : null;
  if (!passOk || step === null || !row.active) {
    const failed = row.failed_count + 1;
    const lock = failed >= MAX_FAILURES ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null;
    run(db, 'UPDATE credentials SET failed_count = ?, locked_until = ? WHERE user_id = ?', [lock ? 0 : failed, lock, row.user_id]);
    throw new SignInError(!row.active ? 'inactive' : passOk ? 'bad_code' : 'bad_password');
  }
  run(db, 'UPDATE credentials SET failed_count = 0, locked_until = NULL, totp_last_step = ?, updated_at = ? WHERE user_id = ?', [step, now().toISOString(), row.user_id]);
  const user = loadAuthUser(db, row.user_id)!;
  createSession(db, req, res, user, 'password', opts);
  return user;
}

/** Administrator: removes a user's password and app link, and ends their sessions. */
export function revokeCredentials(db: DB, admin: AuthUser, userId: number): void {
  const u = get<{ username: string }>(db, 'SELECT username FROM users WHERE id = ?', [userId]);
  if (!u) throw notFound();
  run(db, 'DELETE FROM credentials WHERE user_id = ?', [userId]);
  run(db, 'UPDATE invites SET revoked_at = ? WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL', [now().toISOString(), userId]);
  revokeUserSessions(db, userId, 'credentials_revoked');
  writeAudit(db, admin, { recordType: 'user', recordId: userId, ref: u.username, action: 'credentials_revoked', source: 'admin' });
}

export function credentialStatus(db: DB, userId: number): { has_credentials: boolean; invite_pending: boolean } {
  const c = get(db, 'SELECT 1 AS x FROM credentials WHERE user_id = ?', [userId]);
  const i = get(db, 'SELECT 1 AS x FROM invites WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?', [userId, now().toISOString()]);
  return { has_credentials: !!c, invite_pending: !!i };
}
