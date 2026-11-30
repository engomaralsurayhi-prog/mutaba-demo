import { ALL, type RecordType } from '../../shared/domain';
import type { AuthUser } from '../auth/session';
import type { Param } from '../db/connection';
import { forbidden } from '../lib/http';

/** Small composable WHERE-clause builder using positional parameters. */
export class Where {
  clauses: string[] = [];
  params: Param[] = [];

  add(sql: string, ...params: Param[]): this {
    this.clauses.push(sql);
    this.params.push(...params);
    return this;
  }

  in(column: string, values: readonly Param[]): this {
    if (values.length === 0) return this.add('0');
    return this.add(`${column} IN (${values.map(() => '?').join(',')})`, ...values);
  }

  sql(): string {
    return this.clauses.length ? `WHERE ${this.clauses.map((c) => `(${c})`).join(' AND ')}` : '';
  }

  and(): string {
    return this.clauses.length ? this.clauses.map((c) => `(${c})`).join(' AND ') : '1';
  }
}

/**
 * Server-side data scope for a user: sites × departments × record types, plus role-based
 * narrowing ("منفذ" only sees records assigned to or created by them).
 * Every repository query and by-id fetch must go through this.
 */
export class Scope {
  constructor(public readonly user: AuthUser) {}

  get allSites(): boolean {
    return this.user.scope.sites.includes(ALL);
  }

  /** null = unrestricted. */
  get siteIds(): string[] | null {
    return this.allSites ? null : this.user.scope.sites;
  }

  get deptIds(): number[] | null {
    return this.user.scope.departments.includes(ALL) ? null : this.user.scope.departments.map(Number).filter(Number.isFinite);
  }

  canType(rt: RecordType): boolean {
    const t = this.user.scope.recordTypes;
    return t.includes(ALL) || t.includes(rt);
  }

  assertType(rt: RecordType): void {
    if (!this.canType(rt)) throw forbidden('هذا النوع من السجلات خارج نطاق صلاحيتك');
  }

  /** Executors ("منفذ/مسؤول إجراء") see only records assigned to them. */
  get assignedOnly(): boolean {
    return this.user.role === 'executor';
  }

  /** Whether a requested global site filter is permitted. */
  allowsSite(site: string): boolean {
    return this.allSites || this.user.scope.sites.includes(site);
  }

  /**
   * Restricts a single-site column. `requested` is the global site filter from the UI;
   * when it is outside scope the result is empty (never widened).
   */
  applySite(w: Where, column: string, requested?: string): void {
    const ids = this.siteIds;
    if (ids) w.in(column, ids);
    if (requested) w.add(`${column} = ?`, requested);
  }

  /** Restricts a multi-site record via a join table (record visible if ANY of its sites is in scope). */
  applyMultiSite(w: Where, joinTable: string, fkColumn: string, idExpr: string, requested?: string): void {
    const ids = this.siteIds;
    if (ids) {
      if (ids.length === 0) w.add('0');
      else
        w.add(
          `EXISTS (SELECT 1 FROM ${joinTable} s WHERE s.${fkColumn} = ${idExpr} AND s.site_id IN (${ids.map(() => '?').join(',')}))`,
          ...ids,
        );
    }
    if (requested) w.add(`EXISTS (SELECT 1 FROM ${joinTable} s2 WHERE s2.${fkColumn} = ${idExpr} AND s2.site_id = ?)`, requested);
  }

  applyDept(w: Where, column: string): void {
    const ids = this.deptIds;
    if (ids) {
      if (ids.length === 0) w.add(`${column} IS NULL`);
      else w.add(`(${column} IS NULL OR ${column} IN (${ids.map(() => '?').join(',')}))`, ...ids);
    }
  }
}
