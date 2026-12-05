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

export interface AppOptions {
  /** Absolute path of the built client (dist/client) to serve, if any. */
  staticDir?: string;
  secret?: string;
  secureCookie?: boolean;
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
  app.use(cookieParser(opts.secret ?? sessionSecret()));
  app.use(sessionMiddleware(db, { secure }));

  // Basic hardening headers for a local intranet deployment.
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  const api = express.Router();
  api.get('/health', (_req, res) => {
    res.json({ ok: true });
  });
  api.use('/auth', authRouter(db, { secure }));
  api.use(requireAuth);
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
