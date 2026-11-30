import { all, type DB } from '../../db/connection';
import { loadAuthUser } from '../../auth/session';
import { HttpError } from '../../lib/http';
import { Scope } from '../../scope/scope';
import { TEXT } from '../format';

/** Turns repository errors into short Arabic messages — never stack traces or internal details. */
export function userMessage(e: unknown): string {
  if (e instanceof HttpError) {
    if (e.status === 400 || e.status === 409) return e.message;
    if (e.status === 403 || e.status === 404) return TEXT.noAccess;
  }
  return TEXT.failed;
}

export interface Assignee {
  id: number;
  name: string;
}

/**
 * Active executors/supervisors whose own scope covers the site and transactions, so they can actually
 * open the task they are given (a task without a department is allowed by every department scope).
 */
export function assigneesForSite(db: DB, siteId: string, excludeId?: number | null, departmentId: number | null = null): Assignee[] {
  const candidates = all<{ id: number; name: string }>(
    db,
    `SELECT id, name FROM users WHERE active = 1 AND role IN ('executor','supervisor') ORDER BY name`,
  );
  return candidates.filter((c) => {
    if (c.id === excludeId) return false;
    const u = loadAuthUser(db, c.id);
    if (!u) return false;
    const scope = new Scope(u);
    const depts = scope.deptIds;
    const deptOk = departmentId == null || depts === null || depts.includes(departmentId);
    return scope.allowsSite(siteId) && scope.canType('transaction') && deptOk;
  });
}

export function shortName(name: string): string {
  return name.length > 30 ? `${name.slice(0, 30)}…` : name;
}
