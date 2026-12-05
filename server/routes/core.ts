import { Router } from 'express';
import multer from 'multer';
import {
  AUDIT_ACTION_LABELS,
  AUDIT_ENTITY_LABELS,
  PERIODS,
  RECORD_TYPES,
  ROLE_LABELS,
  ROLE_PERMISSIONS,
  ROLES,
  type Period,
  type Role,
} from '../../shared/domain';
import { writeAudit } from '../audit/audit';
import type { LoginLockout } from '../security/limits';
import { completeInvite, inspectInvite, issueInvite, passwordSignIn, revokeCredentials, SignInError, startInvite } from '../auth/credentials';
import {
  authMode,
  can,
  clearSessionCookie,
  createSession,
  currentUser,
  loadAuthUser,
  requireAuth,
  revokeCurrentSession,
  sessionIdleMinutes,
  toSessionUser,
  type SessionOptions,
} from '../auth/session';
import { all, type DB } from '../db/connection';
import { HttpError, badRequest, forbidden, idParam, qs } from '../lib/http';
import {
  createDepartment,
  createUser,
  listPositions,
  listUsers,
  scopePreview,
  updateDepartment,
  updatePosition,
  updateSite,
  updateUser,
  userOptions,
} from '../repositories/admin';
import { MAX_UPLOAD_BYTES, attachmentForDownload, saveAttachment } from '../repositories/attachments';
import { ask as askAssistant, SUGGESTIONS } from '../repositories/assistant';
import { listAudit } from '../repositories/audit';
import type { AuditRow } from '../repositories/common';
import { computeAlerts, dashboard, markAlertsRead } from '../repositories/dashboard';
import { createOrgUnit, orgUnitTree, orgUnitUsage, updateOrgUnit } from '../repositories/orgUnits';
import { myWork } from '../repositories/myWork';
import { body, ctxOf, listQuery, respondList } from './util';

export function authRouter(db: DB, opts: SessionOptions, lockout?: LoginLockout): Router {
  const r = Router();
  const demoOnly = () => {
    // In production the account picker does not exist at all (security review C1).
    if (authMode() !== 'demo') throw new HttpError(404, 'المسار غير موجود');
  };

  /** What the login screen should offer. Public, carries no user data. */
  r.get('/config', (_req, res) => {
    res.json({ mode: authMode(), nafath: { configured: false }, password: true, idleMinutes: sessionIdleMinutes() });
  });

  /** Demo login screen: lists active demo users (names and roles only). Demo mode only. */
  r.get('/users', (_req, res) => {
    demoOnly();
    const users = all<{ id: number; name: string; role: Role; title: string | null; scope_sites: string; is_demo: number }>(
      db,
      'SELECT id, name, role, title, scope_sites, is_demo FROM users WHERE active = 1 ORDER BY id',
    );
    res.json(users.map((u) => ({ ...u, roleLabel: ROLE_LABELS[u.role], scope_sites: JSON.parse(u.scope_sites) as string[] })));
  });

  /** Demo sign-in (no password). Demo mode only. */
  r.post('/login', (req, res) => {
    demoOnly();
    const id = Number(body(req).userId);
    const u = Number.isInteger(id) ? loadAuthUser(db, id) : null;
    if (!u) {
      // Failed sign-ins are audited and count toward the address lockout (security review H3/M5).
      lockout?.recordFailure(db, req, 'unknown_or_inactive_user');
      throw badRequest('المستخدم غير موجود أو غير مفعّل');
    }
    lockout?.succeed(req.ip ?? 'unknown');
    createSession(db, req, res, u, 'demo', opts);
    res.json(toSessionUser(u));
  });

  /* ── invitation accounts: password + authenticator app ── */
  r.post('/password', async (req, res) => {
    try {
      const u = await passwordSignIn(db, req, res, body(req), opts);
      lockout?.succeed(req.ip ?? 'unknown');
      res.json(toSessionUser(u));
    } catch (e) {
      if (e instanceof SignInError) lockout?.recordFailure(db, req, e.reason);
      throw e;
    }
  });
  r.post('/invite/inspect', (req, res) => res.json(inspectInvite(db, String(body(req).token ?? ''))));
  r.post('/invite/start', (req, res) => res.json(startInvite(db, String(body(req).token ?? ''))));
  r.post('/invite/complete', async (req, res) => {
    const b = body(req);
    const u = await completeInvite(db, req, res, String(b.token ?? ''), String(b.password ?? ''), String(b.code ?? ''), opts);
    res.json(toSessionUser(u));
  });

  r.post('/logout', (req, res) => {
    if (req.user) {
      revokeCurrentSession(db, req, 'logout');
      writeAudit(db, req.user, { recordType: 'session', recordId: req.user.id, ref: req.user.username, action: 'logout' });
    }
    clearSessionCookie(res, opts);
    res.json({ ok: true });
  });

  r.get('/me', requireAuth, (req, res) => {
    res.json(toSessionUser(currentUser(req)));
  });

  return r;
}

export function coreRouter(db: DB): Router {
  const r = Router();

  /** «اسأل متابعة»: read-only, rule-based answers from the user's own scoped data. */
  r.get('/assistant/suggestions', (_req, res) => {
    res.json({ suggestions: SUGGESTIONS });
  });
  r.post('/assistant', (req, res) => {
    const question = body(req).question;
    if (typeof question !== 'string') throw badRequest('اكتب سؤالك', { field: 'question' });
    res.json(askAssistant(ctxOf(db, req), question));
  });
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

  r.get('/reference', (req, res) => {
    const ctx = ctxOf(db, req);
    const sites = all<{ id: string; name: string; sort: number }>(db, 'SELECT * FROM sites ORDER BY sort').map((s) => ({ ...s, allowed: ctx.scope.allowsSite(s.id) }));
    const departments = all<{ id: number; name: string }>(db, 'SELECT * FROM departments ORDER BY id');
    const units = orgUnitTree(ctx).map(({ id, parent_id, name, kind, site_id, active, depth, path, allowed }) => ({ id, parent_id, name, kind, site_id, active, depth, path, allowed }));
    res.json({ sites, departments, units, users: userOptions(ctx), today: ctx.today, roles: ROLES.map((r) => ({ key: r, label: ROLE_LABELS[r], permissions: ROLE_PERMISSIONS[r] })) });
  });

  r.get('/dashboard', (req, res) => {
    const ctx = ctxOf(db, req);
    if (!can(ctx.user, 'dashboard.view')) throw forbidden();
    const period = (PERIODS as readonly string[]).includes(qs(req, 'period') ?? '') ? (qs(req, 'period') as Period) : 'this_month';
    const site = qs(req, 'site');
    res.json(
      dashboard(ctx, {
        site: site && site !== 'all' ? site : undefined,
        unit: /^[1-9]\d{0,8}$/.test(qs(req, 'unit') ?? '') ? qs(req, 'unit') : undefined,
        period,
        recordType: qs(req, 'recordType'),
        owner: qs(req, 'owner'),
        status: qs(req, 'status'),
        priority: qs(req, 'priority'),
      }),
    );
  });

  /** Personal action panel ("ما المطلوب مني الآن"): scoped to the logged-in user. */
  r.get('/my-work', (req, res) => {
    const ctx = ctxOf(db, req);
    if (!can(ctx.user, 'dashboard.view')) throw forbidden();
    const site = qs(req, 'site');
    res.json(myWork(ctx, { site: site && site !== 'all' ? site : undefined }));
  });

  r.get('/alerts', (req, res) => {
    const ctx = ctxOf(db, req);
    const site = qs(req, 'site');
    let alerts = computeAlerts(ctx, site && site !== 'all' ? site : undefined, /^[1-9]\d{0,8}$/.test(qs(req, 'unit') ?? '') ? qs(req, 'unit') : undefined);
    const rule = qs(req, 'rule');
    if (rule) alerts = alerts.filter((a) => a.rule === rule);
    const state = qs(req, 'state');
    if (state === 'unread') alerts = alerts.filter((a) => !a.read);
    if (state === 'read') alerts = alerts.filter((a) => a.read);
    res.json({ total: alerts.length, unread: alerts.filter((a) => !a.read).length, rows: alerts });
  });

  r.post('/alerts/read', (req, res) => {
    const ctx = ctxOf(db, req);
    const keys = body(req).keys;
    if (!Array.isArray(keys)) throw badRequest('قائمة التنبيهات مطلوبة');
    res.json({ marked: markAlertsRead(ctx, keys.map(String)) });
  });

  r.get('/audit', (req, res) => {
    const ctx = ctxOf(db, req);
    const lq = listQuery(ctx, req);
    respondList(res, ctx, lq, listAudit(ctx, lq), {
      title: 'سجل التدقيق',
      filename: 'audit-log',
      columns: [
        { header: 'الوقت (UTC بدقة كاملة)', value: (a: AuditRow) => a.at },
        { header: 'المستخدم', value: (a) => a.user_name },
        { header: 'الدور', value: (a) => ROLE_LABELS[a.role as Role] ?? a.role },
        { header: 'نوع السجل', value: (a) => AUDIT_ENTITY_LABELS[a.record_type] ?? a.record_type },
        { header: 'رقم السجل', value: (a) => a.record_ref ?? a.record_id },
        { header: 'الإجراء', value: (a) => AUDIT_ACTION_LABELS[a.action] ?? a.action },
        { header: 'القيم قبل', value: (a) => a.before_json },
        { header: 'القيم بعد', value: (a) => a.after_json },
        { header: 'المصدر', value: (a) => a.source },
        { header: 'القناة', value: (a) => a.channel === 'telegram' ? 'تليجرام' : 'الويب' },
      ],
    });
  });

  /* ── attachments ── */
  r.post('/attachments', upload.single('file'), async (req, res) => {
    const ctx = ctxOf(db, req);
    const file = req.file;
    if (!file) throw badRequest('يلزم اختيار ملف');
    const b = body(req);
    // Browsers send the filename as latin1 in multipart headers; restore UTF-8 Arabic names.
    const raw = file.originalname;
    const looksLatin1 = /^[\x00-\xff]*$/.test(raw) && /[\x80-\xff]/.test(raw);
    const decoded = looksLatin1 ? Buffer.from(raw, 'latin1').toString('utf8') : raw;
    const filename = decoded.includes('�') ? raw : decoded;
    res.status(201).json(
      await saveAttachment(ctx, {
        recordType: String(b.record_type ?? ''),
        recordId: Number(b.record_id),
        stage: typeof b.stage === 'string' && b.stage ? b.stage : null,
        filename,
        mime: file.mimetype || null,
        data: file.buffer,
      }),
    );
  });

  r.get('/attachments/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    const a = attachmentForDownload(ctx, idParam(req));
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
    // Type from the validated extension only; files are always downloaded, never rendered in the page.
    res.setHeader('Content-Type', a.mime);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.send(a.data);
  });

  /* ── admin ── */
  r.get('/admin/users', (req, res) => res.json(listUsers(ctxOf(db, req))));
  r.post('/admin/users', (req, res) => res.status(201).json(createUser(ctxOf(db, req), body(req))));
  r.patch('/admin/users/:id', (req, res) => res.json(updateUser(ctxOf(db, req), idParam(req), body(req))));
  r.post('/admin/users/:id/invite', (req, res) => {
    const ctx = ctxOf(db, req);
    if (!can(ctx.user, 'admin.manage')) throw forbidden();
    const { token, expires_at } = issueInvite(db, ctx.user, idParam(req));
    // The token travels in the URL fragment: browsers never send it to the server or in Referer headers.
    res.status(201).json({ path: `/invite#${token}`, expires_at });
  });
  r.delete('/admin/users/:id/credentials', (req, res) => {
    const ctx = ctxOf(db, req);
    if (!can(ctx.user, 'admin.manage')) throw forbidden();
    revokeCredentials(db, ctx.user, idParam(req));
    res.json({ ok: true });
  });
  r.post('/admin/scope-preview', (req, res) => res.json(scopePreview(ctxOf(db, req), body(req))));
  r.patch('/admin/sites/:siteId', (req, res) => res.json(updateSite(ctxOf(db, req), String(req.params.siteId), body(req))));
  r.post('/admin/departments', (req, res) => res.status(201).json(createDepartment(ctxOf(db, req), body(req))));
  r.patch('/admin/departments/:id', (req, res) => res.json(updateDepartment(ctxOf(db, req), idParam(req), body(req))));
  r.get('/admin/org-units', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json({ units: orgUnitTree(ctx), usage: orgUnitUsage(ctx) });
  });
  r.post('/admin/org-units', (req, res) => res.status(201).json(createOrgUnit(ctxOf(db, req), body(req))));
  r.patch('/admin/org-units/:id', (req, res) => res.json(updateOrgUnit(ctxOf(db, req), idParam(req), body(req))));
  r.get('/admin/positions', (req, res) => res.json(listPositions(ctxOf(db, req))));
  r.patch('/admin/positions/:id', (req, res) => res.json(updatePosition(ctxOf(db, req), idParam(req), body(req))));
  r.get('/admin/meta', (req, res) => {
    const ctx = ctxOf(db, req);
    if (!can(ctx.user, 'admin.manage') && !can(ctx.user, 'audit.view')) throw forbidden();
    res.json({ recordTypes: RECORD_TYPES, actions: AUDIT_ACTION_LABELS, entities: AUDIT_ENTITY_LABELS });
  });

  return r;
}
