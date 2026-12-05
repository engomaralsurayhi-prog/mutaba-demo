import type { NextFunction, Request, Response } from 'express';
import { writeAudit } from '../audit/audit';
import type { DB } from '../db/connection';

/**
 * Request rate limits and sign-in lockout (security review H3). In-memory and per process — right for a
 * single server. Behind several servers, move the counters to a shared store (e.g. Redis) with the same API.
 */

const num = (key: string, fallback: number): number => {
  const n = Number(process.env[key]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

/** Fixed-window counter keyed by an arbitrary string. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    readonly limit: number,
    readonly windowMs: number,
  ) {}

  /** Counts one hit; returns how many seconds to wait when the limit is exceeded, else 0. */
  hit(key: string, now = Date.now()): number {
    const e = this.hits.get(key);
    if (!e || e.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      this.sweep(now);
      return 0;
    }
    e.count++;
    return e.count > this.limit ? Math.ceil((e.resetAt - now) / 1000) : 0;
  }

  private lastSweep = 0;
  private sweep(now: number): void {
    if (now - this.lastSweep < this.windowMs) return;
    this.lastSweep = now;
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }
}

/** Who a request is counted against: the signed-in user, otherwise the client address. */
export function clientKey(req: Request): string {
  return req.user ? `u:${req.user.id}` : `ip:${req.ip ?? 'unknown'}`;
}

/** Security events are audited, but at most once per key per window — a flood must not flood the log. */
const reported = new Map<string, number>();
function reportOnce(db: DB, req: Request, action: string, detail: Record<string, unknown>, windowMs: number): void {
  const key = `${action}:${clientKey(req)}:${String(detail.scope ?? '')}`;
  const now = Date.now();
  if ((reported.get(key) ?? 0) > now) return;
  reported.set(key, now + windowMs);
  writeAudit(db, req.user ?? null, { recordType: 'security', recordId: null, action, after: { ...detail, ip: req.ip ?? null, path: req.path }, source: 'security' });
}

function tooMany(res: Response, retryAfter: number): void {
  res.setHeader('Retry-After', String(retryAfter));
  res.status(429).json({ error: `طلبات كثيرة خلال وقت قصير — حاول بعد ${retryAfter} ثانية` });
}

/** Express middleware enforcing one limiter. `scope` names it in the audit log. */
export function rateLimit(db: DB, scope: string, limiter: RateLimiter) {
  return (req: Request, res: Response, next: NextFunction) => {
    const wait = limiter.hit(`${scope}:${clientKey(req)}`);
    if (!wait) return next();
    reportOnce(db, req, 'rate_limited', { scope, limit: limiter.limit, window_s: limiter.windowMs / 1000 }, limiter.windowMs);
    tooMany(res, wait);
  };
}

/** The limits in force; each can be tuned by the organization through the environment. */
export function defaultLimiters() {
  const minute = 60_000;
  return {
    // Every API call, per user (or per address before sign-in).
    api: new RateLimiter(num('MUTABA_RATE_API_PER_MIN', 300), minute),
    // Sign-in attempts per address, successful or not.
    auth: new RateLimiter(num('MUTABA_RATE_AUTH_PER_MIN', 30), minute),
    // The assistant writes an audit row per question: kept well below the general limit.
    assistant: new RateLimiter(num('MUTABA_RATE_ASSISTANT_PER_MIN', 30), minute),
    // Uploads are memory-heavy (up to 10 MB each).
    upload: new RateLimiter(num('MUTABA_RATE_UPLOAD_PER_MIN', 20), minute),
  };
}

/**
 * Sign-in lockout: after N failed attempts from one address within the window, further attempts from that
 * address are refused until the lock expires. Successful sign-in clears the counter.
 */
export class LoginLockout {
  private failures = new Map<string, { count: number; firstAt: number; lockedUntil: number }>();
  readonly maxFailures = num('MUTABA_LOGIN_MAX_FAILURES', 5);
  readonly windowMs = num('MUTABA_LOGIN_FAILURE_WINDOW_MINUTES', 15) * 60_000;
  readonly lockMs = num('MUTABA_LOGIN_LOCK_MINUTES', 15) * 60_000;

  /** Seconds left on the lock for this address, or 0. */
  lockedFor(ip: string, now = Date.now()): number {
    const e = this.failures.get(ip);
    return e && e.lockedUntil > now ? Math.ceil((e.lockedUntil - now) / 1000) : 0;
  }

  /** Records a failure; returns true when this failure triggered a lock. */
  fail(ip: string, now = Date.now()): boolean {
    let e = this.failures.get(ip);
    if (!e || now - e.firstAt > this.windowMs) e = { count: 0, firstAt: now, lockedUntil: 0 };
    e.count++;
    const locked = e.count >= this.maxFailures;
    if (locked) e.lockedUntil = now + this.lockMs;
    this.failures.set(ip, e);
    return locked;
  }

  succeed(ip: string): void {
    this.failures.delete(ip);
  }

  /** Middleware: refuses sign-in requests from a locked address. */
  guard(db: DB) {
    return (req: Request, res: Response, next: NextFunction) => {
      const wait = this.lockedFor(req.ip ?? 'unknown');
      if (!wait) return next();
      reportOnce(db, req, 'login_locked', { scope: 'login' }, 60_000);
      res.setHeader('Retry-After', String(wait));
      res.status(429).json({ error: `تم إيقاف محاولات الدخول مؤقتاً بعد محاولات فاشلة متكررة — حاول بعد ${Math.ceil(wait / 60)} دقيقة` });
    };
  }

  /** Records a failed sign-in in the audit log (always — failures are the events to watch). */
  recordFailure(db: DB, req: Request, reason: string): void {
    const ip = req.ip ?? 'unknown';
    const locked = this.fail(ip);
    writeAudit(db, null, { recordType: 'session', recordId: null, action: 'login_denied', after: { reason, ip, locked }, source: 'security' });
  }
}
