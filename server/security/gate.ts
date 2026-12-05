import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { securityEvent } from './events';

/**
 * Invitation gate for a hosted demo (MUTABA_ACCESS_GATE=1): nobody reaches the platform — not even its
 * login page — without a personal invitation link from the owner.
 *
 * Invitations are signed (HMAC-SHA256 with MUTABA_ACCESS_KEY) rather than stored, so they survive hosts
 * whose disk is wiped on every restart. Each carries a name, an expiry and an id.
 *  - Revoke one:  add its id to MUTABA_ACCESS_REVOKED (comma-separated).
 *  - Revoke all:  change MUTABA_ACCESS_KEY.
 * The owner link (which can issue invitations) is printed to the server log at start-up — only the host
 * account can read it.
 */
export const GATE_COOKIE = 'mutaba_access';
const SECURE_GATE_COOKIE = '__Host-mutaba_access';
const MAX_DAYS = 90;

export function gateEnabled(): boolean {
  return process.env.MUTABA_ACCESS_GATE === '1';
}

function key(): Buffer {
  const k = process.env.MUTABA_ACCESS_KEY?.trim() ?? '';
  if (k.length < 32) throw new Error('MUTABA_ACCESS_KEY (32+ characters) is required when MUTABA_ACCESS_GATE=1');
  return Buffer.from(k);
}

export interface AccessGrant {
  /** Invitee name (shown in the log). */
  n: string;
  /** Expiry, epoch seconds. */
  e: number;
  /** Invitation id. */
  i: string;
  /** Owner: may issue invitations. */
  o?: 1;
}

const sign = (payload: string) => createHmac('sha256', key()).update(payload).digest('base64url');

export function createGrant(name: string, days: number, owner = false): { token: string; grant: AccessGrant } {
  const grant: AccessGrant = { n: name.slice(0, 80), e: Math.floor(Date.now() / 1000) + Math.min(MAX_DAYS, Math.max(1, days)) * 86400, i: randomBytes(6).toString('base64url'), ...(owner ? { o: 1 as const } : {}) };
  const payload = Buffer.from(JSON.stringify(grant)).toString('base64url');
  return { token: `${payload}.${sign(payload)}`, grant };
}

export function verifyGrant(token: unknown, nowMs = Date.now()): AccessGrant | null {
  if (typeof token !== 'string' || token.length > 1000) return null;
  const [payload, mac] = token.split('.');
  if (!payload || !mac) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let g: AccessGrant;
  try {
    g = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as AccessGrant;
  } catch {
    return null;
  }
  if (typeof g.e !== 'number' || g.e * 1000 <= nowMs || typeof g.i !== 'string') return null;
  const revoked = (process.env.MUTABA_ACCESS_REVOKED ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (revoked.includes(g.i)) return null;
  return g;
}

export function publicBase(): string {
  return (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:4173').replace(/\/+$/, '');
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string): string {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><link rel="stylesheet" href="/access/gate.css"></head><body><main><img src="/logo.svg" alt="" width="56" height="56"><h1>${esc(title)}</h1>${body}</main></body></html>`;
}

const CSS = `body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f6f7f7;font-family:system-ui,"Segoe UI",Tahoma,sans-serif;color:#1f2a2a}
main{max-width:34rem;margin:1rem;padding:2rem;background:#fff;border:1px solid #dde3e2;border-radius:12px;text-align:center}
h1{font-size:1.35rem;margin:.75rem 0}p{line-height:1.8;color:#4a5555}form{display:grid;gap:.75rem;text-align:right;margin-top:1rem}
label{font-size:.9rem;color:#4a5555}input{font:inherit;padding:.6rem .75rem;border:1px solid #c9d3d1;border-radius:8px}
button{font:inherit;padding:.7rem;border:0;border-radius:8px;background:#006b5c;color:#fff;font-weight:600;cursor:pointer}
.link{direction:ltr;word-break:break-all;background:#eef4f3;border:1px solid #c9d3d1;border-radius:8px;padding:.75rem;font-family:monospace;font-size:.85rem;text-align:left;user-select:all}
.muted{font-size:.85rem;color:#6d7075}.err{color:#8a3323}`;

const BYPASS = new Set(['/api/health', '/access', '/access/gate.css', '/access/admin', '/logo.svg']);

function publicPaths(): string[] {
  return (process.env.MUTABA_ACCESS_PUBLIC_PATHS ?? '/mutaba-video.mp4').split(',').map((s) => s.trim()).filter(Boolean);
}

function cookieName(secure: boolean) {
  return secure ? SECURE_GATE_COOKIE : GATE_COOKIE;
}

export function readGrant(req: Request, secure: boolean): AccessGrant | null {
  const c = (req.cookies as Record<string, string> | undefined)?.[cookieName(secure)];
  return verifyGrant(c);
}

/** The gate itself plus the /access routes (accept an invitation, owner page). */
export function accessGate(opts: { secure: boolean }): Router {
  const r = express.Router();
  r.get('/access/gate.css', (_req, res) => {
    res.type('text/css').setHeader('Cache-Control', 'public, max-age=3600');
    res.send(CSS);
  });

  // Accept an invitation: /access?t=<token>
  r.get('/access', (req, res) => {
    const token = typeof req.query.t === 'string' ? req.query.t : '';
    const g = token ? verifyGrant(token) : readGrant(req, opts.secure);
    res.setHeader('Cache-Control', 'no-store').setHeader('Referrer-Policy', 'no-referrer');
    if (!g) {
      if (token) securityEvent({ action: 'access_denied', category: 'authentication', outcome: 'failure', ip: req.ip ?? null, path: '/access', detail: { reason: 'invalid_or_expired_invite' } });
      res.status(403).send(page('النسخة متاحة بدعوة فقط', '<p class="err">رابط الدعوة غير صالح أو منتهي.</p><p>اطلب رابطاً جديداً من صاحب المنصة.</p>'));
      return;
    }
    if (token) {
      res.cookie(cookieName(opts.secure), token, { httpOnly: true, secure: opts.secure, sameSite: 'lax', path: '/', maxAge: g.e * 1000 - Date.now() });
      securityEvent({ action: 'access_granted', category: 'authentication', outcome: 'success', ip: req.ip ?? null, path: '/access', detail: { invite: g.i, name: g.n, owner: !!g.o } });
    }
    res.redirect(303, '/');
  });

  // Owner: issue invitation links.
  r.use('/access/admin', express.urlencoded({ extended: false, limit: '4kb' }));
  r.all('/access/admin', (req, res) => {
    const g = readGrant(req, opts.secure);
    res.setHeader('Cache-Control', 'no-store');
    if (!g?.o) {
      res.status(403).send(page('غير مسموح', '<p>هذه الصفحة لصاحب المنصة فقط.</p>'));
      return;
    }
    let result = '';
    if (req.method === 'POST') {
      const origin = req.headers.origin;
      const host = req.headers['x-forwarded-host'] ?? req.headers.host;
      if (origin && new URL(origin).host !== host) {
        res.status(403).send(page('طلب مرفوض', '<p>مصدر الطلب ليس المنصة.</p>'));
        return;
      }
      const name = String((req.body as Record<string, unknown>)?.name ?? '').trim();
      const days = Number((req.body as Record<string, unknown>)?.days) || 14;
      if (!name) result = '<p class="err">اكتب اسم المدعو.</p>';
      else {
        const { token, grant } = createGrant(name, days);
        const link = `${publicBase()}/access?t=${token}`;
        securityEvent({ action: 'access_invite_issued', category: 'iam', outcome: 'success', ip: req.ip ?? null, detail: { invite: grant.i, name: grant.n, expires: new Date(grant.e * 1000).toISOString(), by: g.i } });
        result = `<p>دعوة <b>${esc(grant.n)}</b> — صالحة حتى ${new Date(grant.e * 1000).toISOString().slice(0, 10)} — رقمها <b dir="ltr">${grant.i}</b></p><div class="link">${esc(link)}</div><p class="muted">انسخ الرابط وأرسله للشخص مباشرة. لإلغائه لاحقاً أضف رقمه إلى MUTABA_ACCESS_REVOKED.</p>`;
      }
    }
    res.send(
      page(
        'دعوات نسخة العرض',
        `${result}<form method="post" action="/access/admin"><label for="n">اسم المدعو</label><input id="n" name="name" required maxlength="80"><label for="d">مدة الصلاحية (أيام، حتى ${MAX_DAYS})</label><input id="d" name="days" type="number" min="1" max="${MAX_DAYS}" value="14"><button type="submit">إنشاء رابط دعوة</button></form><p class="muted">كل رابط شخصي. الدخول للمنصة بعده يتم بحسابات العرض التجريبية.</p>`,
      ),
    );
  });

  // Everything else needs a valid invitation cookie.
  r.use((req: Request, res: Response, next: NextFunction) => {
    if (BYPASS.has(req.path) || publicPaths().includes(req.path)) return next();
    if (readGrant(req, opts.secure)) return next();
    if (req.path.startsWith('/api/')) {
      res.status(401).json({ error: 'هذه النسخة متاحة بدعوة فقط', gate: true });
      return;
    }
    res.status(403).setHeader('Cache-Control', 'no-store');
    res.send(page('النسخة متاحة بدعوة فقط', '<p>منصة «متابعة» — نسخة عرض خاصة.</p><p>الدخول يتطلب رابط دعوة شخصياً من صاحب المنصة.</p>'));
  });
  return r;
}

/** Start-up: the owner link, written to the server log only. */
export function ownerLinkForLog(): string {
  const { token } = createGrant('المالك', 30, true);
  return `${publicBase()}/access?t=${token}`;
}
