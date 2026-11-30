import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { ROLE_LABELS, ROLE_PERMISSIONS, type Permission, type Role, type SessionUser, type UserScope } from '../../shared/domain';
import { DATA_DIR, get, type DB } from '../db/connection';
import { HttpError } from '../lib/http';

export const SESSION_COOKIE = 'mutaba_sid';

export interface AuthUser {
  id: number;
  name: string;
  username: string;
  role: Role;
  scope: UserScope;
  isDemo: boolean;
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
export function sessionSecret(): string {
  if (process.env.MUTABA_SECRET) return process.env.MUTABA_SECRET;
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
    scope: {
      sites: parseList(row.scope_sites),
      departments: parseList(row.scope_departments),
      recordTypes: parseList(row.scope_record_types),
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
    isDemo: u.isDemo,
    permissions: ROLE_PERMISSIONS[u.role],
  };
}

/**
 * Prototype authentication: the signed cookie carries the user id chosen on the login screen.
 * To plug in real auth later, replace this middleware (and the /api/auth/login route) only —
 * everything downstream consumes `req.user`.
 */
export function sessionMiddleware(db: DB) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const raw = (req.signedCookies as Record<string, unknown> | undefined)?.[SESSION_COOKIE];
    const id = typeof raw === 'string' ? Number(raw) : NaN;
    if (Number.isInteger(id) && id > 0) {
      const u = loadAuthUser(db, id);
      if (u) req.user = u;
    }
    next();
  };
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
