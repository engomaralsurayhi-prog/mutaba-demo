import type { Request } from 'express';
import { PERIODS, type Period } from '../../shared/domain';
import type { AuthUser } from '../auth/session';
import { all, type DB } from '../db/connection';
import { periodRange, today, type Range } from '../lib/dates';
import { qs } from '../lib/http';
import { Scope } from '../scope/scope';

/** Request context passed to every repository function. */
export interface Ctx {
  db: DB;
  user: AuthUser;
  scope: Scope;
  today: string;
}

export function makeCtx(db: DB, user: AuthUser): Ctx {
  return { db, user, scope: new Scope(user), today: today() };
}

/** Inlines a validated ISO date as an SQL literal (dates are always server-generated). */
export function lit(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`invalid date literal: ${date}`);
  return `'${date}'`;
}

export interface ListQuery {
  q?: string;
  site?: string;
  period: Period;
  range: Range | null;
  status?: string;
  type?: string;
  owner?: string;
  priority?: string;
  kpi?: string;
  tab?: string;
  page: number;
  pageSize: number;
  sort?: string;
  dir: 'asc' | 'desc';
  format?: string;
  raw: Record<string, string | undefined>;
}

export function parseListQuery(req: Request, ref: string = today()): ListQuery {
  const periodRaw = qs(req, 'period');
  const period: Period = (PERIODS as readonly string[]).includes(periodRaw ?? '') ? (periodRaw as Period) : 'all';
  const pageSizeRaw = Number(qs(req, 'pageSize') ?? 25);
  const raw: Record<string, string | undefined> = {};
  for (const k of Object.keys(req.query)) raw[k] = qs(req, k);
  const site = qs(req, 'site');
  return {
    q: qs(req, 'q'),
    site: site && site !== 'all' ? site : undefined,
    period,
    range: periodRange(period, ref),
    status: qs(req, 'status'),
    type: qs(req, 'type'),
    owner: qs(req, 'owner'),
    priority: qs(req, 'priority'),
    kpi: qs(req, 'kpi'),
    tab: qs(req, 'tab'),
    page: Math.max(1, Math.floor(Number(qs(req, 'page') ?? 1)) || 1),
    pageSize: Math.min(500, Math.max(1, Number.isFinite(pageSizeRaw) ? Math.floor(pageSizeRaw) : 25)),
    sort: qs(req, 'sort'),
    dir: qs(req, 'dir') === 'desc' ? 'desc' : 'asc',
    format: qs(req, 'format'),
    raw,
  };
}

/** Coerces an arbitrary value into an SQLite bind parameter. */
export function toParam(v: unknown): string | number | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return JSON.stringify(v);
}

/** Builds a ListQuery programmatically (dashboard, alerts, reports). */
export function makeListQuery(ref: string, o: Partial<ListQuery> & { period?: Period } = {}): ListQuery {
  const period = o.period ?? 'all';
  return {
    period,
    range: o.range !== undefined ? o.range : periodRange(period, ref),
    page: 1,
    pageSize: 25,
    dir: 'asc',
    raw: {},
    ...o,
  };
}

/** Same query without pagination. */
export function unpaged(lq: ListQuery): ListQuery {
  return { ...lq, format: 'all' };
}

/** Builds a "LIMIT/OFFSET" clause; CSV export and internal "all" queries ignore pagination. */
export function limitClause(lq: ListQuery): string {
  if (lq.format === 'csv' || lq.format === 'all') return '';
  return ` LIMIT ${lq.pageSize} OFFSET ${(lq.page - 1) * lq.pageSize}`;
}

export function likeParam(q: string): string {
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

export interface AttachmentRow {
  id: number;
  record_type: string;
  record_id: number;
  stage: string | null;
  filename: string;
  mime: string | null;
  size: number;
  uploaded_by: number;
  uploaded_by_name: string;
  uploaded_at: string;
}

export function attachmentsFor(db: DB, recordType: string, recordIds: number[]): AttachmentRow[] {
  if (!recordIds.length) return [];
  return all<AttachmentRow>(
    db,
    `SELECT a.id, a.record_type, a.record_id, a.stage, a.filename, a.mime, a.size, a.uploaded_by, u.name AS uploaded_by_name, a.uploaded_at
     FROM attachments a JOIN users u ON u.id = a.uploaded_by
     WHERE a.record_type = ? AND a.record_id IN (${recordIds.map(() => '?').join(',')})
     ORDER BY a.uploaded_at`,
    [recordType, ...recordIds],
  );
}

export interface CommentRow {
  id: number;
  kind: string;
  body: string;
  author_id: number;
  author_name: string;
  author_role: string;
  created_at: string;
}

export function commentsFor(db: DB, recordType: string, recordId: number): CommentRow[] {
  return all<CommentRow>(
    db,
    `SELECT c.id, c.kind, c.body, c.author_id, u.name AS author_name, u.role AS author_role, c.created_at
     FROM comments c JOIN users u ON u.id = c.author_id
     WHERE c.record_type = ? AND c.record_id = ? ORDER BY c.created_at`,
    [recordType, recordId],
  );
}

export interface AuditRow {
  id: number;
  at: string;
  user_id: number | null;
  user_name: string | null;
  role: string | null;
  record_type: string;
  record_id: number | null;
  record_ref: string | null;
  action: string;
  before_json: string | null;
  after_json: string | null;
  sites_json: string;
  source: string | null;
  channel: string;
}

/** Timeline for a record: its own audit entries plus those of child entities (e.g. versions). */
export function timelineFor(db: DB, items: { type: string; ids: number[] }[]): AuditRow[] {
  const parts: string[] = [];
  const params: (string | number)[] = [];
  for (const it of items) {
    if (!it.ids.length) continue;
    parts.push(`(record_type = ? AND record_id IN (${it.ids.map(() => '?').join(',')}))`);
    params.push(it.type, ...it.ids);
  }
  if (!parts.length) return [];
  return all<AuditRow>(db, `SELECT * FROM audit_log WHERE ${parts.join(' OR ')} ORDER BY at DESC, id DESC`, params);
}

/** Next reference number in the form PREFIX-YYYY-NNN. */
export function nextRef(db: DB, table: string, prefix: string, year: string): string {
  const rows = all<{ ref: string }>(db, `SELECT ref FROM ${table} WHERE ref LIKE ?`, [`${prefix}-${year}-%`]);
  let max = 0;
  for (const r of rows) {
    const n = Number(r.ref.split('-').pop());
    if (n > max) max = n;
  }
  return `${prefix}-${year}-${String(max + 1).padStart(3, '0')}`;
}
