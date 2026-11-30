import { Router, type Request } from 'express';
import { can, currentUser } from '../auth/session';
import { all, type DB } from '../db/connection';
import { forbidden, idParam } from '../lib/http';
import { body } from '../routes/util';
import { createLinkCode, linkStatus, setTelegramPrefs, unlinkTelegram } from './service';

/** «حسابي ← ربط تليجرام» and the admin link column. Never returns the bot token. */
export function telegramRouter(db: DB) {
  const r = Router();

  r.get('/status', (req, res) => {
    res.json(linkStatus(db, currentUser(req).id));
  });

  r.post('/link-code', (req, res) => {
    res.status(201).json(createLinkCode(db, currentUser(req)));
  });

  r.patch('/prefs', (req, res) => {
    res.json(setTelegramPrefs(db, currentUser(req), body(req)));
  });

  r.delete('/link', (req, res) => {
    const user = currentUser(req);
    unlinkTelegram(db, user.id, user, 'web');
    res.json({ ok: true });
  });

  const requireAdmin = (req: Request) => {
    const user = currentUser(req);
    if (!can(user, 'admin.manage')) throw forbidden();
    return user;
  };

  r.get('/admin-links', (req, res) => {
    requireAdmin(req);
    res.json(
      all(db, 'SELECT u.id, CASE WHEN l.user_id IS NULL THEN 0 ELSE 1 END AS telegram_linked FROM users u LEFT JOIN telegram_links l ON l.user_id = u.id ORDER BY u.id'),
    );
  });

  r.delete('/admin-links/:id', (req, res) => {
    const admin = requireAdmin(req);
    unlinkTelegram(db, idParam(req), admin, 'web'); // no-op when not linked
    res.json({ ok: true });
  });

  return r;
}
