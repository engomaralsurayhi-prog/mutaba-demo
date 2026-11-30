import type { Request, Response } from 'express';
import { PERIOD_LABELS, ROLE_LABELS } from '../../shared/domain';
import { currentUser } from '../auth/session';
import { get, type DB } from '../db/connection';
import { sendCsv, type CsvColumn } from '../lib/csv';
import { makeCtx, parseListQuery, type Ctx, type ListQuery } from '../repositories/common';

export function ctxOf(db: DB, req: Request): Ctx {
  return makeCtx(db, currentUser(req));
}

export function listQuery(ctx: Ctx, req: Request): ListQuery {
  return parseListQuery(req, ctx.today);
}

export function body(req: Request): Record<string, unknown> {
  return req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
}

/** Header lines describing data coverage and filter scope for exported files. */
export function csvMeta(ctx: Ctx, lq: ListQuery, title: string, total: number): string[] {
  const siteName = lq.site ? (get<{ name: string }>(ctx.db, 'SELECT name FROM sites WHERE id = ?', [lq.site])?.name ?? lq.site) : 'كل المواقع المصرح بها';
  const scopeSites = ctx.scope.allSites ? 'كل المواقع' : ctx.user.scope.sites.join('، ');
  const filters = Object.entries(lq.raw)
    .filter(([k, v]) => v && !['format', 'page', 'pageSize', 'site', 'period'].includes(k))
    .map(([k, v]) => `${k}=${v}`)
    .join('؛ ');
  return [
    `منصة متابعة — ${title}`,
    `تاريخ التوليد: ${new Date().toISOString()} (التوقيت: ${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
    `المستخدم: ${ctx.user.name} — ${ROLE_LABELS[ctx.user.role]} — نطاق المواقع: ${scopeSites}`,
    `الموقع: ${siteName} — الفترة: ${PERIOD_LABELS[lq.period]}${lq.range ? ` (${lq.range.start} إلى ${lq.range.end})` : ''}`,
    `عوامل التصفية: ${filters || 'لا يوجد'} — عدد السجلات: ${total}`,
    'ملاحظة: لا يتضمن هذا التصدير أي مبالغ أو غرامات',
  ];
}

export function respondList<T>(
  res: Response,
  ctx: Ctx,
  lq: ListQuery,
  result: { total: number; rows: T[] },
  csv: { title: string; filename: string; columns: CsvColumn<T>[] },
): void {
  if (lq.format === 'csv') {
    sendCsv(res, csv.filename, csv.columns, result.rows, csvMeta(ctx, lq, csv.title, result.total));
    return;
  }
  res.json({ total: result.total, page: lq.page, pageSize: lq.pageSize, rows: result.rows });
}
