import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { ROLE_LABELS, ROLE_PERMISSIONS, type Permission, type Role, type SessionUser, type UserScope } from '../../shared/domain';
import { writeAudit } from '../audit/audit';
import { DATA_DIR, get, run, type DB } from '../db/connection';
import { HttpError } from '../lib/http';

export const SESSION_COOKIE = 'mutaba_sid';
/** Name used over HTTPS: the __Host- prefix makes the browser refuse it unless Secure, Path=/ and no Domain. */
export const SECURE_SESSION_COOKIE = '__Host-mutaba_sid';

/**
 * Authentication mode.
 * - `demo`: the account picker (no passwords) — for the presentation and training copy only.
 * - `production`: the account picker is switched off entirely; sign-in happens only through a verified
 *   national identity (Nafath) via `loginWithVerifiedNationalId`. Fails closed: until the Nafath connector
 *   is configured, nobody can sign in.
 * Default: `production` when NODE_ENV=production, otherwise `demo`. Set MUTABA_AUTH_MODE to override.
 */
export type AuthMode = 'demo' | 'production';
export function authMode(): AuthMode {
  const m = process.env.MUTABA_AUTH_MODE;
  if (m === 'demo' || m === 'production') return m;
  return process.env.NODE_ENV === 'production' ? 'production' : 'demo';
}

/** Idle and absolute session lifetimes (minutes), configurable for the organization's policy. */
function minutesEnv(key: string, fallback: number): number {
  const n = Number(process.env[key]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
export const sessionIdleMinutes = () => minutesEnv('MUTABA_SESSION_IDLE_MINUTES', 30);
export const sessionMaxMinutes = () => minutesEnv('MUTABA_SESSION_MAX_MINUTES', 8 * 60);

export interface AuthUser {
  id: number;
  name: string;
  username: string;
  role: Role;
  scope: UserScope;
  isDemo: boolean;
  /** The unit the user belongs to (default owner unit of what they create). */
  orgUnitId?: number | null;
  /** Set only for actions invoked through a trusted channel adapter. */
  channel?: 'web' | 'telegram';
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/** Secret used to sign the session cookie. Persisted under data/ so restarts keep sessions. */
function missingKey(name: string): never {
  throw new Error(`${name} is required in production mode`);
}

export function sessionSecret(): string {
  if (process.env.MUTABA_SECRET) return process.env.MUTABA_SECRET;
  // In production, keys come only from the secrets vault through the environment — never from a file on disk.
  if (authMode() === 'production') throw new Error('MUTABA_SECRET is required in production mode');
  const file = resolve(DATA_DIR, '.session-secret');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  mkdirSync(DATA_DIR, { recursive: true });
  const secret = randomBytes(32).toString('hex');
  writeFileSync(file, secret, 'utf8');
  return secret;
}

interface UserRow {
  id: number;
  name: string;
  username: string;
  role: Role;
  active: number;
  is_demo: number;
  scope_sites: string;
  scope_departments: string;
  scope_record_types: string;
  scope_units: string;
  org_unit_id: number | null;
}

function parseList(s: string): string[] {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export function loadAuthUser(db: DB, id: number): AuthUser | null {
  const row = get<UserRow>(db, 'SELECT * FROM users WHERE id = ? AND active = 1', [id]);
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    role: row.role,
    isDemo: !!row.is_demo,
    orgUnitId: row.org_unit_id,
    scope: {
      sites: parseList(row.scope_sites),
      departments: parseList(row.scope_departments),
      recordTypes: parseList(row.scope_record_types),
      units: parseList(row.scope_units),
    },
  };
}

export function toSessionUser(u: AuthUser): SessionUser {
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    role: u.role,
    roleLabel: ROLE_LABELS[u.role],
    scope: u.scope,
    orgUnitId: u.orgUnitId ?? null,
    isDemo: u.isDemo,
    permissions: ROLE_PERMISSIONS[u.role],
  };
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

export interface SessionOptions {
  /** Serve the cookie as Secure / __Host- / SameSite=Strict (HTTPS deployments). */
  secure: boolean;
}

function cookieName(secure: boolean): string {
  return secure ? SECURE_SESSION_COOKIE : SESSION_COOKIE;
}

interface SessionRow {
  id: string;
  user_id: number;
  method: 'demo' | 'nafath';
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
}

/**
 * Server-side sessions (security review H1). The cookie holds a random 256-bit token; the database keeps
 * only its SHA-256, so a stolen database cannot be replayed as cookies. Sessions end on logout, on idle
 * timeout, at the absolute lifetime, or when an administrator disables the user.
 */
export function sessionMiddleware(db: DB, opts: SessionOptions = { secure: false }) {
  const name = cookieName(opts.secure);
  return (req: Request, res: Response, next: NextFunction) => {
    const token = (req.cookies as Record<string, unknown> | undefined)?.[name];
    if (typeof token !== 'string' || token.length < 32) return next();
    const id = sha256(token);
    const row = get<SessionRow>(db, 'SELECT id, user_id, method, last_seen_at, expires_at, revoked_at FROM sessions WHERE id = ?', [id]);
    const now = Date.now();
    const valid =
      row &&
      !row.revoked_at &&
      Date.parse(row.expires_at) > now &&
      now - Date.parse(row.last_seen_at) <= sessionIdleMinutes() * 60_000;
    const u = valid ? loadAuthUser(db, row.user_id) : null;
    if (!row || !valid || !u) {
      if (row && !row.revoked_at) {
        run(db, 'UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE id = ?', [new Date(now).toISOString(), u === null && valid ? 'user_inactive' : 'expired', id]);
      }
      res.clearCookie(name, { path: '/', secure: opts.secure, httpOnly: true, sameSite: opts.secure ? 'strict' : 'lax' });
      return next();
    }
    // Sliding idle window; write at most once a minute to keep the database quiet.
    if (now - Date.parse(row.last_seen_at) > 60_000) run(db, 'UPDATE sessions SET last_seen_at = ? WHERE id = ?', [new Date(now).toISOString(), id]);
    req.user = u;
    (req as Request & { sessionId?: string }).sessionId = id;
    next();
  };
}

/** Creates a fresh session (new token every sign-in — no fixation) and sets the cookie. */
export function createSession(db: DB, req: Request, res: Response, user: AuthUser, method: 'demo' | 'nafath' | 'password', opts: SessionOptions): void {
  revokeCurrentSession(db, req, 'replaced');
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  const expires = new Date(now.getTime() + sessionMaxMinutes() * 60_000);
  run(db, 'INSERT INTO sessions (id, user_id, method, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?,?,?,?,?,?,?,?)', [
    sha256(token),
    user.id,
    method,
    now.toISOString(),
    now.toISOString(),
    expires.toISOString(),
    req.ip ?? null,
    String(req.headers['user-agent'] ?? '').slice(0, 200) || null,
  ]);
  run(db, 'UPDATE users SET last_login = ? WHERE id = ?', [now.toISOString(), user.id]);
  writeAudit(db, user, { recordType: 'session', recordId: user.id, ref: user.username, action: 'login', source: method === 'demo' ? 'demo-login' : method, after: { ip: req.ip ?? null, method } });
  res.cookie(cookieName(opts.secure), token, {
    httpOnly: true,
    secure: opts.secure,
    sameSite: opts.secure ? 'strict' : 'lax',
    path: '/',
    maxAge: sessionMaxMinutes() * 60_000,
  });
}

/** Ends the request's session on the server (the old cookie stops working immediately). */
export function revokeCurrentSession(db: DB, req: Request, reason: string): void {
  const id = (req as Request & { sessionId?: string }).sessionId;
  if (id) run(db, 'UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked_at IS NULL', [new Date().toISOString(), reason, id]);
}

/** Ends every open session of a user (used when an administrator disables the account). */
export function revokeUserSessions(db: DB, userId: number, reason: string): number {
  return run(db, 'UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE user_id = ? AND revoked_at IS NULL', [new Date().toISOString(), reason, userId]).changes;
}

export function clearSessionCookie(res: Response, opts: SessionOptions): void {
  res.clearCookie(cookieName(opts.secure), { path: '/', secure: opts.secure, httpOnly: true, sameSite: opts.secure ? 'strict' : 'lax' });
}

/* ── National identity (Nafath) ─────────────────────────────────────────────────────────────── */

/** Saudi national ID / iqama: 10 digits starting with 1 (citizen) or 2 (resident). */
export function normalizeNationalId(v: unknown): string | null {
  const s = String(v ?? '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\s+/g, '');
  return /^[12]\d{9}$/.test(s) ? s : null;
}

/**
 * Keyed hash of a national ID (HMAC-SHA256). The key is MUTABA_NID_KEY, falling back to the session secret.
 * Keep the key in the secrets vault: changing it orphans every stored mapping.
 */
export function nationalIdHash(nationalId: string): string {
  const key = process.env.MUTABA_NID_KEY || (authMode() === 'production' ? missingKey('MUTABA_NID_KEY') : sessionSecret());
  return createHmac('sha256', key).update(`nid:${nationalId}`).digest('hex');
}

/**
 * The single entry point for a Nafath sign-in. The Nafath connector (to be added once the organization
 * receives its integration documents from the National Information Center) must call this ONLY after it has
 * verified the identity assertion itself. Returns the signed-in user, or null when no active user is mapped
 * to that national ID — an audited denial, never an automatic account creation.
 */
export function loginWithVerifiedNationalId(db: DB, req: Request, res: Response, nationalId: string, opts: SessionOptions): AuthUser | null {
  const nid = normalizeNationalId(nationalId);
  const row = nid ? get<{ id: number }>(db, 'SELECT id FROM users WHERE national_id_hash = ? AND active = 1', [nationalIdHash(nid)]) : undefined;
  const user = row ? loadAuthUser(db, row.id) : null;
  if (!user) {
    writeAudit(db, null, { recordType: 'session', recordId: null, action: 'login_denied', after: { method: 'nafath', national_id_last4: nid ? nid.slice(-4) : null }, source: 'nafath' });
    return null;
  }
  createSession(db, req, res, { ...user, channel: 'web' }, 'nafath', opts);
  return user;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next(new HttpError(401, 'يلزم تسجيل الدخول'));
  next();
}

export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new HttpError(401, 'يلزم تسجيل الدخول');
  return req.user;
}

export function can(user: AuthUser, p: Permission): boolean {
  return ROLE_PERMISSIONS[user.role].includes(p);
}

export function requirePermission(user: AuthUser, p: Permission): void {
  if (!can(user, p)) throw new HttpError(403, 'لا تملك صلاحية تنفيذ هذا الإجراء');
}
