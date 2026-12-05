import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { loginWithVerifiedNationalId, nationalIdHash } from '../server/auth/session';
import { all, get, run } from '../server/db/connection';
import { listUsers, updateUser } from '../server/repositories/admin';
import { ctxFor, seededDb, startServer, type TestServer } from './helpers';

const db = seededDb();
let srv: TestServer;
beforeAll(async () => {
  srv = await startServer(db);
});
afterAll(async () => {
  await srv.close();
});
afterEach(() => {
  delete process.env.MUTABA_AUTH_MODE;
});

const userId = (username: string) => get<{ id: number }>(db, 'SELECT id FROM users WHERE username = ?', [username])!.id;
const token = (cookie: string) => decodeURIComponent(cookie.split('=')[1]!);
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

describe('server-side sessions (security review H1)', () => {
  it('a cookie stops working the moment the user logs out', async () => {
    const cookie = await srv.login('supervisor.all');
    expect((await srv.api(cookie, '/api/auth/me')).status).toBe(200);
    await srv.api(cookie, '/api/auth/logout', { method: 'POST' });
    // The exact replay that succeeded during the review must now fail.
    expect((await srv.api(cookie, '/api/auth/me')).status).toBe(401);
  });

  it('stores only a hash of the session token, never the token', async () => {
    const cookie = await srv.login('supervisor.all');
    const t = token(cookie);
    expect(t.length).toBeGreaterThanOrEqual(43); // 256-bit random, base64url
    expect(get(db, 'SELECT id FROM sessions WHERE id = ?', [t])).toBeUndefined();
    expect(get(db, 'SELECT id FROM sessions WHERE id = ?', [sha(t)])).toBeDefined();
  });

  it('expires after the idle timeout', async () => {
    const cookie = await srv.login('supervisor.all');
    run(db, 'UPDATE sessions SET last_seen_at = ? WHERE id = ?', [new Date(Date.now() - 2 * 3600_000).toISOString(), sha(token(cookie))]);
    expect((await srv.api(cookie, '/api/auth/me')).status).toBe(401);
    expect(get<{ revoked_reason: string }>(db, 'SELECT revoked_reason FROM sessions WHERE id = ?', [sha(token(cookie))])!.revoked_reason).toBe('expired');
  });

  it('expires at the absolute lifetime even when active', async () => {
    const cookie = await srv.login('supervisor.all');
    run(db, 'UPDATE sessions SET expires_at = ? WHERE id = ?', [new Date(Date.now() - 1000).toISOString(), sha(token(cookie))]);
    expect((await srv.api(cookie, '/api/auth/me')).status).toBe(401);
  });

  it('a new sign-in issues a new token (no session fixation)', async () => {
    const a = await srv.login('supervisor.all');
    const b = await srv.login('supervisor.all');
    expect(token(a)).not.toBe(token(b));
  });

  it('disabling a user ends all of their sessions immediately', async () => {
    const cookie = await srv.login('executor.demo');
    expect((await srv.api(cookie, '/api/auth/me')).status).toBe(200);
    updateUser(ctxFor(db, 'admin.demo'), userId('executor.demo'), { active: false });
    expect((await srv.api(cookie, '/api/auth/me')).status).toBe(401);
    const open = all(db, "SELECT id FROM sessions WHERE user_id = ? AND revoked_at IS NULL", [userId('executor.demo')]);
    expect(open).toHaveLength(0);
    updateUser(ctxFor(db, 'admin.demo'), userId('executor.demo'), { active: true });
  });
});

describe('production mode (security review C1)', () => {
  it('removes the account picker and the password-less login entirely', async () => {
    process.env.MUTABA_AUTH_MODE = 'production';
    expect((await fetch(`${srv.url}/api/auth/users`)).status).toBe(404);
    const login = await fetch(`${srv.url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: 6 }) });
    expect(login.status).toBe(404);
    const cfg = (await (await fetch(`${srv.url}/api/auth/config`)).json()) as { mode: string; nafath: { configured: boolean } };
    expect(cfg.mode).toBe('production');
    expect(cfg.nafath.configured).toBe(false); // fails closed until the connector exists
  });

  it('demo mode keeps the account picker for the presentation copy', async () => {
    process.env.MUTABA_AUTH_MODE = 'demo';
    expect((await fetch(`${srv.url}/api/auth/users`)).status).toBe(200);
  });
});

describe('national identity mapping (Nafath slot)', () => {
  const admin = () => ctxFor(db, 'admin.demo');
  const fakeReq = () => ({ cookies: {}, headers: {}, ip: '127.0.0.1' }) as unknown as Request;
  const fakeRes = () => {
    const cookies: { name: string; value: string; opts: Record<string, unknown> }[] = [];
    return { cookies, res: { cookie: (name: string, value: string, opts: Record<string, unknown>) => cookies.push({ name, value, opts }) } as unknown as Response };
  };

  it('validates the ID, keeps only a hash + last 4 digits, and never returns or audits the hash', () => {
    expect(() => updateUser(admin(), userId('supervisor.all'), { national_id: '12345' })).toThrow(/10 أرقام/);
    expect(() => updateUser(admin(), userId('supervisor.all'), { national_id: '3123456789' })).toThrow(/10 أرقام/);
    updateUser(admin(), userId('supervisor.all'), { national_id: '1012345678' });
    const row = get<{ national_id_hash: string; national_id_last4: string }>(db, 'SELECT national_id_hash, national_id_last4 FROM users WHERE id = ?', [userId('supervisor.all')])!;
    expect(row.national_id_hash).toBe(nationalIdHash('1012345678'));
    expect(row.national_id_hash).not.toContain('1012345678');
    expect(row.national_id_last4).toBe('5678');
    const listed = listUsers(admin()).find((u) => u.username === 'supervisor.all')!;
    expect(listed).not.toHaveProperty('national_id_hash');
    expect(listed.national_id_last4).toBe('5678');
    const audit = all<{ after_json: string | null }>(db, "SELECT after_json FROM audit_log WHERE record_type = 'user' ORDER BY id DESC LIMIT 5");
    for (const a of audit) expect(a.after_json ?? '').not.toContain('national_id_hash');
  });

  it('refuses to map the same ID to two users', () => {
    expect(() => updateUser(admin(), userId('leader.demo'), { national_id: '1012345678' })).toThrow(/مستخدم آخر/);
  });

  it('a verified Nafath identity signs in the mapped user with a nafath session', () => {
    const { cookies, res } = fakeRes();
    const u = loginWithVerifiedNationalId(db, fakeReq(), res, '1012345678', { secure: true });
    expect(u?.username).toBe('supervisor.all');
    expect(cookies[0]!.name).toBe('__Host-mutaba_sid');
    expect(cookies[0]!.opts).toMatchObject({ secure: true, httpOnly: true, sameSite: 'strict' });
    const s = get<{ method: string }>(db, 'SELECT method FROM sessions WHERE id = ?', [sha(cookies[0]!.value)])!;
    expect(s.method).toBe('nafath');
  });

  it('an unmapped or disabled identity is denied and audited — no account is created', () => {
    const before = all(db, 'SELECT id FROM users').length;
    const { cookies, res } = fakeRes();
    expect(loginWithVerifiedNationalId(db, fakeReq(), res, '2099999999', { secure: true })).toBeNull();
    expect(cookies).toHaveLength(0);
    expect(all(db, 'SELECT id FROM users').length).toBe(before);
    const denied = get<{ after_json: string }>(db, "SELECT after_json FROM audit_log WHERE action = 'login_denied' ORDER BY id DESC LIMIT 1")!;
    expect(denied.after_json).toContain('9999');
    expect(denied.after_json).not.toContain('2099999999');
  });
});

describe('HTTPS-only deployment (security review H2)', () => {
  let url = '';
  let server: Server;
  beforeAll(async () => {
    const app = createApp(db, { secret: 'test-secret', secureCookie: true });
    server = await new Promise((r) => {
      const s = app.listen(0, () => r(s));
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  const https = { 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json' };

  it('redirects plain HTTP to HTTPS and refuses plain-HTTP writes', async () => {
    const r = await fetch(`${url}/api/auth/config`, { redirect: 'manual' });
    expect(r.status).toBe(308);
    expect(r.headers.get('location')).toMatch(/^https:\/\//);
    const w = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(w.status).toBe(403);
  });

  it('lets the host health probe through over HTTP', async () => {
    expect((await fetch(`${url}/api/health`)).status).toBe(200);
  });

  it('sends HSTS and a Secure, __Host-, SameSite=Strict session cookie over HTTPS', async () => {
    const r = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: https, body: JSON.stringify({ userId: userId('supervisor.all') }) });
    expect(r.status).toBe(200);
    expect(r.headers.get('strict-transport-security')).toContain('max-age=31536000');
    const c = r.headers.get('set-cookie') ?? '';
    expect(c).toMatch(/^__Host-mutaba_sid=/);
    expect(c).toMatch(/; Secure/);
    expect(c).toMatch(/SameSite=Strict/);
  });
});
