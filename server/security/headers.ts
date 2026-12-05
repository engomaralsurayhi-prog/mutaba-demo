import type { NextFunction, Request, Response } from 'express';
import { writeAudit } from '../audit/audit';
import type { DB } from '../db/connection';

/**
 * Browser-side protections (security review M1, M4).
 */

/**
 * Content-Security-Policy. Everything the platform loads is its own (fonts are bundled, no CDN), so the
 * policy is "self only". `data:` images are needed for the Telegram linking QR code.
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "media-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  next();
}

const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * CSRF protection by origin (security review M4), on top of the SameSite cookie. Browsers always send
 * `Origin` on cross-site writes; a write whose Origin is not this site — or that the browser marks as
 * cross-site — is refused. Non-browser clients (scripts, tests) send neither and are unaffected; they
 * still need a valid session cookie. Extra trusted origins: MUTABA_ALLOWED_ORIGINS (comma-separated).
 */
export function sameOriginWrites(db: DB) {
  const extra = (process.env.MUTABA_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return (req: Request, res: Response, next: NextFunction) => {
    if (!WRITE.has(req.method)) return next();
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    const host = req.headers['x-forwarded-host'] ?? req.headers.host;
    let ok = true;
    if (origin && origin !== 'null') {
      try {
        const o = new URL(origin);
        ok = o.host === host || extra.includes(origin);
      } catch {
        ok = false;
      }
    } else if (origin === 'null' || site === 'cross-site') {
      ok = false;
    }
    if (ok) return next();
    writeAudit(db, req.user ?? null, { recordType: 'security', recordId: null, action: 'csrf_blocked', after: { origin: origin ?? null, site: site ?? null, path: req.path }, source: 'security' });
    res.status(403).json({ error: 'طلب مرفوض: مصدره ليس المنصة' });
  };
}
