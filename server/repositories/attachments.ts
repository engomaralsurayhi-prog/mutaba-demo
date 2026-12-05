import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { can } from '../auth/session';
import { writeAudit } from '../audit/audit';
import { DATA_DIR, get, run } from '../db/connection';
import { nowIso } from '../lib/dates';
import { badRequest, forbidden, HttpError, notFound } from '../lib/http';
import { scanUpload, type ScanResult } from '../security/scan';
import { dataKey, decrypt, encrypt } from '../security/secrets';
import { getEmployee, getJustification } from './attendance';
import type { Ctx } from './common';
import { getDeliverable } from './deliverables';
import { getFact } from './facts';
import { getObservation } from './observations';
import { getTransaction } from './transactions';

export const UPLOAD_DIR = resolve(DATA_DIR, 'uploads');
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/**
 * Allowed file types (security review M3). Legacy Office formats (.doc/.xls) are excluded: they carry macros
 * and cannot be content-checked simply. The served Content-Type comes from this table, never from the
 * browser-supplied MIME type.
 */
export const FILE_TYPES: Record<string, { mime: string; check: (b: Buffer) => boolean }> = {
  '.pdf': { mime: 'application/pdf', check: (b) => starts(b, '%PDF-') },
  '.png': { mime: 'image/png', check: (b) => starts(b, '\x89PNG\r\n\x1a\n') },
  '.jpg': { mime: 'image/jpeg', check: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.jpeg': { mime: 'image/jpeg', check: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.webp': { mime: 'image/webp', check: (b) => starts(b, 'RIFF') && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', check: (b) => starts(b, 'PK\x03\x04') },
  '.xlsx': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', check: (b) => starts(b, 'PK\x03\x04') },
  '.csv': { mime: 'text/csv; charset=utf-8', check: isPlainText },
  '.txt': { mime: 'text/plain; charset=utf-8', check: isPlainText },
};
export const ALLOWED_EXT = Object.keys(FILE_TYPES);

function starts(b: Buffer, sig: string): boolean {
  return b.length >= sig.length && b.subarray(0, sig.length).equals(Buffer.from(sig, 'latin1'));
}

/** Valid UTF-8 with no NUL bytes and no HTML/script markup at the start (no polyglot uploads). */
function isPlainText(b: Buffer): boolean {
  if (b.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return false;
  }
  return !/^\s*<(?:!doctype|html|script|svg)/i.test(b.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, ''));
}

/** Content type to serve for a stored file — from its (validated) extension only. */
export function mimeForName(name: string): string {
  return FILE_TYPES[extname(name).toLowerCase()]?.mime ?? 'application/octet-stream';
}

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

export async function saveAttachment(
  ctx: Ctx,
  input: { recordType: string; recordId: number; stage: string | null; filename: string; mime: string | null; data: Buffer },
  scan: (data: Buffer) => Promise<ScanResult> = scanUpload,
) {
  if (!(ATTACHABLE as readonly string[]).includes(input.recordType)) throw badRequest('نوع سجل غير مدعوم للمرفقات');
  const sites = parentSites(ctx, input.recordType, input.recordId);
  if (!canUpload(ctx, input.recordType)) throw forbidden();
  const ext = extname(input.filename).toLowerCase();
  const type = Object.hasOwn(FILE_TYPES, ext) ? FILE_TYPES[ext] : undefined;
  if (!type) throw badRequest(`نوع الملف غير مسموح. الأنواع المسموحة: ${ALLOWED_EXT.join('، ')}`);
  if (input.data.length > MAX_UPLOAD_BYTES) throw badRequest('حجم الملف يتجاوز 10 ميجابايت');
  // The content must match the extension: a renamed executable or HTML page is refused.
  if (!type.check(input.data)) throw badRequest('محتوى الملف لا يطابق امتداده');
  // Malware scan (security review M2) — after the cheap checks, before anything touches the disk.
  const result = await scan(input.data);
  if (result.status === 'infected') {
    writeAudit(ctx.db, ctx.user, { recordType: 'security', recordId: null, action: 'upload_blocked', after: { filename: input.filename, signature: result.signature, record: `${input.recordType}:${input.recordId}` }, sites, source: 'security' });
    throw badRequest('الملف مرفوض: اكتُشفت فيه برمجية ضارة');
  }
  if (result.status === 'unavailable') throw new HttpError(503, 'فحص الملفات من البرمجيات الضارة غير متاح حالياً — لا يمكن رفع الملفات. أبلغ مدير المنصة');
  if (!existsSync(UPLOAD_DIR)) mkdirSync(UPLOAD_DIR, { recursive: true });
  // Random name with no extension: nothing on disk reveals or executes as the original type.
  const stored = randomUUID();
  // Encrypted at rest with AES-256-GCM, bound to its stored name (security review H4).
  writeFileSync(resolve(UPLOAD_DIR, stored), encrypt(dataKey('MUTABA_FILE_KEY'), input.data, stored));
  const { id } = run(
    ctx.db,
    'INSERT INTO attachments (record_type, record_id, stage, filename, stored_name, mime, size, uploaded_by, uploaded_at, encrypted, scan_status) VALUES (?,?,?,?,?,?,?,?,?,1,?)',
    [input.recordType, input.recordId, input.stage, input.filename, stored, type.mime, input.data.length, ctx.user.id, nowIso(), result.status],
  );
  writeAudit(ctx.db, ctx.user, {
    recordType: input.recordType,
    recordId: input.recordId,
    action: 'upload',
    after: { filename: input.filename, size: input.data.length, stage: input.stage, scan: result.status },
    sites,
    source: 'attachment',
  });
  return { id, filename: input.filename, size: input.data.length };
}

export function attachmentForDownload(ctx: Ctx, id: number): { data: Buffer; filename: string; mime: string } {
  const a = get<{ record_type: string; record_id: number; filename: string; stored_name: string; encrypted: number }>(
    ctx.db,
    'SELECT record_type, record_id, filename, stored_name, encrypted FROM attachments WHERE id = ?',
    [id],
  );
  if (!a) throw notFound();
  parentSites(ctx, a.record_type, a.record_id); // scope check (404 when out of scope)
  const path = resolve(UPLOAD_DIR, a.stored_name);
  if (!path.startsWith(UPLOAD_DIR + '/') && !path.startsWith(UPLOAD_DIR + '\\')) throw notFound();
  if (!existsSync(path)) throw notFound();
  const raw = readFileSync(path);
  let data: Buffer;
  try {
    data = a.encrypted ? decrypt(dataKey('MUTABA_FILE_KEY'), raw, a.stored_name) : raw;
  } catch {
    // Wrong key or tampered file: never serve it.
    throw new HttpError(500, 'تعذر فك تشفير الملف');
  }
  // Type from the original name's validated extension (legacy rows kept the extension on the stored name).
  return { data, filename: a.filename, mime: mimeForName(a.filename) };
}
