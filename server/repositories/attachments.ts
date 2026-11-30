import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { can } from '../auth/session';
import { writeAudit } from '../audit/audit';
import { DATA_DIR, get, run } from '../db/connection';
import { nowIso } from '../lib/dates';
import { badRequest, forbidden, notFound } from '../lib/http';
import { getEmployee, getJustification } from './attendance';
import type { Ctx } from './common';
import { getDeliverable } from './deliverables';
import { getFact } from './facts';
import { getObservation } from './observations';
import { getTransaction } from './transactions';

export const UPLOAD_DIR = resolve(DATA_DIR, 'uploads');
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const ALLOWED_EXT = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.txt'];

export const ATTACHABLE = ['transaction', 'deliverable', 'deliverable_version', 'observation', 'fact', 'justification', 'employee'] as const;

/**
 * Resolves the parent record through its scoped getter — this is the access check for both
 * upload and download. Returns the sites for the audit entry.
 */
function parentSites(ctx: Ctx, recordType: string, recordId: number): (string | null)[] {
  switch (recordType) {
    case 'transaction':
      return [getTransaction(ctx, recordId).site_id];
    case 'deliverable':
      return getDeliverable(ctx, recordId).site_ids.split(',');
    case 'deliverable_version': {
      const v = get<{ deliverable_id: number }>(ctx.db, 'SELECT deliverable_id FROM deliverable_versions WHERE id = ?', [recordId]);
      if (!v) throw notFound();
      return getDeliverable(ctx, v.deliverable_id).site_ids.split(',');
    }
    case 'observation':
      return [getObservation(ctx, recordId).site_id];
    case 'fact':
      return getFact(ctx, recordId).site_ids.split(',');
    case 'justification':
      return [getJustification(ctx, recordId).site_id];
    case 'employee': {
      // Private employee documents require explicit permission.
      if (!can(ctx.user, 'employee.private_docs')) throw forbidden('وثائق الموظف الخاصة تتطلب إذناً صريحاً');
      return [getEmployee(ctx, recordId).site_id];
    }
    default:
      throw badRequest('نوع سجل غير مدعوم للمرفقات');
  }
}

function canUpload(ctx: Ctx, recordType: string): boolean {
  if (recordType === 'fact') return can(ctx.user, 'facts.manage');
  if (recordType === 'deliverable_version' || recordType === 'deliverable') return can(ctx.user, 'deliverable.review') || can(ctx.user, 'records.update');
  if (recordType === 'justification' || recordType === 'employee') return can(ctx.user, 'attendance.manage');
  return can(ctx.user, 'records.create') || can(ctx.user, 'records.update');
}

export function saveAttachment(
  ctx: Ctx,
  input: { recordType: string; recordId: number; stage: string | null; filename: string; mime: string | null; data: Buffer },
) {
  if (!(ATTACHABLE as readonly string[]).includes(input.recordType)) throw badRequest('نوع سجل غير مدعوم للمرفقات');
  const sites = parentSites(ctx, input.recordType, input.recordId);
  if (!canUpload(ctx, input.recordType)) throw forbidden();
  const ext = extname(input.filename).toLowerCase();
  if (!ALLOWED_EXT.includes(ext)) throw badRequest(`نوع الملف غير مسموح. الأنواع المسموحة: ${ALLOWED_EXT.join('، ')}`);
  if (input.data.length > MAX_UPLOAD_BYTES) throw badRequest('حجم الملف يتجاوز 10 ميجابايت');
  if (!existsSync(UPLOAD_DIR)) mkdirSync(UPLOAD_DIR, { recursive: true });
  const stored = `${randomUUID()}${ext}`;
  writeFileSync(resolve(UPLOAD_DIR, stored), input.data);
  const { id } = run(
    ctx.db,
    'INSERT INTO attachments (record_type, record_id, stage, filename, stored_name, mime, size, uploaded_by, uploaded_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [input.recordType, input.recordId, input.stage, input.filename, stored, input.mime, input.data.length, ctx.user.id, nowIso()],
  );
  writeAudit(ctx.db, ctx.user, {
    recordType: input.recordType,
    recordId: input.recordId,
    action: 'upload',
    after: { filename: input.filename, size: input.data.length, stage: input.stage },
    sites,
    source: 'attachment',
  });
  return { id, filename: input.filename, size: input.data.length };
}

export function attachmentForDownload(ctx: Ctx, id: number): { path: string; filename: string; mime: string | null } {
  const a = get<{ record_type: string; record_id: number; filename: string; stored_name: string; mime: string | null }>(
    ctx.db,
    'SELECT record_type, record_id, filename, stored_name, mime FROM attachments WHERE id = ?',
    [id],
  );
  if (!a) throw notFound();
  parentSites(ctx, a.record_type, a.record_id); // scope check (404 when out of scope)
  const path = resolve(UPLOAD_DIR, a.stored_name);
  if (!path.startsWith(UPLOAD_DIR) || !existsSync(path)) throw notFound();
  return { path, filename: a.filename, mime: a.mime };
}
