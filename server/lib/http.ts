import { securityEvent } from '../security/events';
import type { NextFunction, Request, Response } from 'express';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = () => new HttpError(404, 'السجل غير موجود أو خارج نطاق صلاحيتك');
export const forbidden = (msg = 'لا تملك صلاحية تنفيذ هذا الإجراء') => new HttpError(403, msg);
export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, details);
export const conflict = (msg: string) => new HttpError(409, msg);

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    // Permission refusals go to the security event log (security review M5).
    if (err.status === 403) securityEvent({ action: 'access_denied', category: 'iam', outcome: 'failure', user: req.user ? { id: req.user.id, role: req.user.role } : null, ip: req.ip ?? null, path: req.originalUrl.split('?')[0] ?? null, detail: { method: req.method } });
    res.status(err.status).json({ error: err.message, details: err.details });
    return;
  }
  if (err && typeof err === 'object' && (err as { name?: string }).name === 'MulterError') {
    const code = (err as { code?: string }).code;
    res.status(400).json({ error: code === 'LIMIT_FILE_SIZE' ? 'حجم الملف يتجاوز 10 ميجابايت' : 'تعذر رفع الملف' });
    return;
  }
  if (err && typeof err === 'object' && (err as { type?: string }).type === 'entity.parse.failed') {
    res.status(400).json({ error: 'صيغة الطلب غير صالحة' });
    return;
  }
  console.error(err);
  // Only the fact and the place — the error text can hold data and stays in the server output.
  securityEvent({ action: 'server_error', category: 'web', outcome: 'failure', user: req.user ? { id: req.user.id, role: req.user.role } : null, ip: req.ip ?? null, path: req.originalUrl.split('?')[0] ?? null, detail: { method: req.method } });
  res.status(500).json({ error: 'حدث خطأ غير متوقع في الخادم' });
}

/** Reads a string query param (first value). */
export function qs(req: Request, key: string): string | undefined {
  const v = (req.query as Record<string, unknown>)[key];
  if (Array.isArray(v)) return typeof v[0] === 'string' ? v[0] : undefined;
  return typeof v === 'string' && v !== '' ? v : undefined;
}

export function idParam(req: Request): number {
  const raw = req.params.id;
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw notFound();
  return id;
}

/** Body helpers with light validation. */
export function str(body: Record<string, unknown>, key: string, opts: { required?: boolean; max?: number } = {}): string | null {
  const v = body[key];
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
    if (opts.required) throw badRequest(`الحقل «${fieldLabel(key)}» مطلوب`, { field: key });
    return null;
  }
  if (typeof v !== 'string' && typeof v !== 'number') throw badRequest(`قيمة غير صالحة للحقل «${fieldLabel(key)}»`, { field: key });
  const s = String(v).trim();
  if (opts.max && s.length > opts.max) throw badRequest(`الحقل «${fieldLabel(key)}» أطول من المسموح`, { field: key });
  return s;
}

export function oneOf<T extends string>(
  body: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  opts: { required?: boolean } = {},
): T | null {
  const v = str(body, key, opts);
  if (v === null) return null;
  if (!(allowed as readonly string[]).includes(v)) throw badRequest(`قيمة غير صالحة للحقل «${fieldLabel(key)}»`, { field: key });
  return v as T;
}

export function intOrNull(body: Record<string, unknown>, key: string, opts: { required?: boolean } = {}): number | null {
  const v = body[key];
  if (v === undefined || v === null || v === '') {
    if (opts.required) throw badRequest(`الحقل «${fieldLabel(key)}» مطلوب`, { field: key });
    return null;
  }
  const n = Number(v);
  if (!Number.isInteger(n)) throw badRequest(`قيمة غير صالحة للحقل «${fieldLabel(key)}»`, { field: key });
  return n;
}

const FIELD_LABELS: Record<string, string> = {
  subject: 'الموضوع',
  type: 'النوع',
  site_id: 'الموقع',
  department_id: 'الإدارة',
  due_date: 'الموعد المستهدف',
  owner_id: 'المسؤول',
  next_step: 'الخطوة التالية',
  priority: 'الأولوية',
  description: 'الوصف',
  severity: 'الأهمية',
  responsible_party: 'الجهة المسؤولة',
  notes: 'الملاحظات',
  body: 'النص',
  text: 'النص',
  name: 'الاسم',
  username: 'الحساب',
  role: 'الدور',
  status: 'الحالة',
  date: 'التاريخ',
  employee_id: 'الموظف',
  from_date: 'من تاريخ',
  to_date: 'إلى تاريخ',
  clause: 'البند المرتبط',
  start_date: 'تاريخ البدء',
  approval_due: 'موعد الاعتماد',
  decision: 'القرار',
  review_notes: 'ملاحظات المراجعة',
};
function fieldLabel(key: string): string {
  return FIELD_LABELS[key] ?? key;
}
