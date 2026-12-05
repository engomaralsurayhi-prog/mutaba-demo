import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireAuth, sessionMiddleware, sessionSecret } from './auth/session';
import type { DB } from './db/connection';
import { errorHandler, HttpError } from './lib/http';
import { attendanceRouter, coverageRouter, employeesRouter, justificationsRouter } from './routes/attendance';
import { authRouter, coreRouter } from './routes/core';
import { deliverablesRouter } from './routes/deliverables';
import { factsRouter } from './routes/facts';
import { observationsRouter } from './routes/observations';
import { reportsRouter } from './routes/reports';
import { transactionsRouter } from './routes/transactions';
import { telegramRouter } from './telegram/routes';
import { sameOriginWrites, securityHeaders } from './security/headers';
import { accessGate, gateEnabled } from './security/gate';
import { defaultLimiters, LoginLockout, rateLimit } from './security/limits';

export interface AppOptions {
  /** Absolute path of the built client (dist/client) to serve, if any. */
  staticDir?: string;
  secret?: string;
  secureCookie?: boolean;
  /** Invitation gate in front of everything (defaults to MUTABA_ACCESS_GATE=1). */
  accessGate?: boolean;
}

export function createApp(db: DB, opts: AppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.use(express.json({ limit: '5mb' }));
  const secure = !!opts.secureCookie;
  if (secure) {
    // Behind the hosting proxy (TLS terminated upstream): trust its X-Forwarded-Proto for req.secure.
    app.set('trust proxy', 1);
    // HTTPS only (security review H2): redirect plain HTTP and pin HTTPS with HSTS.
    app.use((req, res, next) => {
      // The host's internal health probe may arrive over plain HTTP; it reads no data.
      if (!req.secure && req.path !== '/api/health') {
        if (req.method === 'GET' || req.method === 'HEAD') return res.redirect(308, `https://${req.headers.host ?? ''}${req.originalUrl}`);
        return res.status(403).json({ error: 'يلزم الاتصال عبر HTTPS' });
      }
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      next();
    });
  }
  // Security headers incl. Content-Security-Policy (security review M1).
  app.use(securityHeaders);
  app.use(cookieParser(opts.secret ?? sessionSecret()));
  // Hosted demo: nothing past this point without a personal invitation (MUTABA_ACCESS_GATE=1).
  if (opts.accessGate ?? gateEnabled()) app.use(accessGate({ secure }));
  app.use(sessionMiddleware(db, { secure }));

  // Limits (security review H3) — after the session, so signed-in users are counted per account.
  const limits = defaultLimiters();
  const lockout = new LoginLockout();

  const api = express.Router();
  api.get('/health', (_req, res) => {
    res.json({ ok: true });
  });
  // CSRF: writes must come from the platform itself (security review M4).
  api.use(sameOriginWrites(db));
  api.use(rateLimit(db, 'api', limits.api));
  api.use('/auth/login', rateLimit(db, 'auth', limits.auth), lockout.guard(db));
  api.use('/auth/password', rateLimit(db, 'auth', limits.auth), lockout.guard(db));
  api.use('/auth/invite', rateLimit(db, 'auth', limits.auth));
  api.use('/auth', authRouter(db, { secure }, lockout));
  api.use(requireAuth);
  api.use('/assistant', rateLimit(db, 'assistant', limits.assistant));
  api.post('/attachments', rateLimit(db, 'upload', limits.upload));
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  api.use('/transactions', transactionsRouter(db));
  api.use('/deliverables', deliverablesRouter(db));
  api.use('/attendance', attendanceRouter(db));
  api.use('/justifications', justificationsRouter(db));
  api.use('/employees', employeesRouter(db));
  api.use('/observations', observationsRouter(db));
  api.use('/facts', factsRouter(db));
  api.use('/reports', reportsRouter(db));
  api.use('/telegram', telegramRouter(db));
  api.use('/', coverageRouter(db));
  api.use('/', coreRouter(db));
  api.use((_req, _res, next) => next(new HttpError(404, 'المسار غير موجود')));
  app.use('/api', api);

  if (opts.staticDir && existsSync(opts.staticDir)) {
    const dir = resolve(opts.staticDir);
    app.use(express.static(dir, { index: false, maxAge: '1h' }));
    // SPA fallback for client-side routes.
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
      res.sendFile(resolve(dir, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
