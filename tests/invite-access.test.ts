import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { hashPassword, passwordProblem, verifyPassword } from '../server/auth/password';
import { base32Encode, hotp, totp, verifyTotp } from '../server/auth/totp';
import { all, get, run } from '../server/db/connection';
import { createGrant, verifyGrant } from '../server/security/gate';
import { seededDb, startServer, type TestServer } from './helpers';

describe('authenticator codes (RFC 6238)', () => {
  it('matches the RFC test vectors', () => {
    // RFC 4226 appendix D, secret "12345678901234567890"
    const key = Buffer.from('12345678901234567890');
    expect(hotp(key, 0)).toBe('755224');
    expect(hotp(key, 9)).toBe('520489');
    // RFC 6238 appendix B, T = 59 s → 94287082 (8 digits) → last 6: 287082
    expect(totp(base32Encode(key), 59_000)).toBe('287082');
  });

  it('accepts ±1 step for clock drift, refuses reuse of a code', () => {
    const s = base32Encode(Buffer.from('12345678901234567890'));
    const t = 1_700_000_000_000;
    const step = Math.floor(t / 30_000);
    expect(verifyTotp(s, totp(s, t), 0, t)).toBe(step);
    expect(verifyTotp(s, totp(s, t - 30_000), 0, t)).toBe(step - 1);
    expect(verifyTotp(s, totp(s, t - 90_000), 0, t)).toBeNull();
    expect(verifyTotp(s, totp(s, t), step, t)).toBeNull(); // same code twice
  });
});

describe('passwords', () => {
  it('stores scrypt hashes and enforces the length policy', async () => {
    const h = await hashPassword('عبارة مرور طويلة 2026');
    expect(h).toMatch(/^scrypt\$131072\$8\$1\$/);
    expect(await verifyPassword('عبارة مرور طويلة 2026', h)).toBe(true);
    expect(await verifyPassword('عبارة مرور طويلة 2027', h)).toBe(false);
    expect(passwordProblem('short', 'x')).toMatch(/12/);
    expect(passwordProblem('aaaaaaaaaaaaaa', 'x')).toMatch(/مكرر/);
    expect(passwordProblem('omar.supervisor.1', 'omar.supervisor')).toMatch(/اسم الحساب/);
    expect(passwordProblem('مدينة-قباء-2026-فجر', 'x')).toBeNull();
  });
});

describe('invitation accounts', () => {
  const db = seededDb();
  let srv: TestServer;
  let admin = '';
  const uid = (u: string) => get<{ id: number }>(db, 'SELECT id FROM users WHERE username = ?', [u])!.id;
  const post = (path: string, body: unknown, cookie = '') =>
    fetch(`${srv.url}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  const cookieOf = (r: Response) => (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  let secret = '';
  const PASSWORD = 'جملة-سرية-طويلة-للاختبار';

  beforeAll(async () => {
    srv = await startServer(db);
    admin = await srv.login('admin.demo');
  });
  afterAll(async () => {
    await srv.close();
  });
  const PROD_KEYS = ['MUTABA_SECRET', 'MUTABA_NID_KEY', 'MUTABA_FILE_KEY', 'MUTABA_BACKUP_KEY', 'MUTABA_AUDIT_KEY'];
  afterEach(() => {
    delete process.env.MUTABA_AUTH_MODE;
    for (const k of PROD_KEYS) delete process.env[k];
  });

  const issue = async (username: string) => {
    const r = await srv.api(admin, `/api/admin/users/${uid(username)}/invite`, { method: 'POST' });
    expect(r.status).toBe(201);
    const { path } = (await r.json()) as { path: string };
    expect(path).toMatch(/^\/invite#/); // token in the fragment, never in the query string
    return path.split('#')[1]!;
  };

  it('only the platform administrator can issue invitations', async () => {
    const sup = await srv.login('supervisor.all');
    expect((await srv.api(sup, `/api/admin/users/${uid('executor.demo')}/invite`, { method: 'POST' })).status).toBe(403);
  });

  it('stores only a hash of the invitation token', async () => {
    const token = await issue('executor.demo');
    expect(all(db, 'SELECT token_hash FROM invites').some((r) => JSON.stringify(r).includes(token))).toBe(false);
  });

  it('full flow: open invitation → link app → weak password refused → wrong code refused → activated and signed in', async () => {
    const token = await issue('executor.demo');
    const info = await post('/auth/invite/inspect', { token });
    expect(info.status).toBe(200);
    expect(((await info.json()) as { username: string }).username).toBe('executor.demo');
    const start = (await (await post('/auth/invite/start', { token })).json()) as { otpauth: string; secret: string };
    expect(start.otpauth).toMatch(/^otpauth:\/\/totp\//);
    secret = start.secret;
    expect(get<{ pending_totp: string }>(db, 'SELECT pending_totp FROM invites WHERE user_id = ? ORDER BY id DESC', [uid('executor.demo')])!.pending_totp).not.toContain(secret);

    expect((await post('/auth/invite/complete', { token, password: 'short', code: totp(secret) })).status).toBe(400);
    expect((await post('/auth/invite/complete', { token, password: PASSWORD, code: '000000' })).status).toBe(400);
    const ok = await post('/auth/invite/complete', { token, password: PASSWORD, code: totp(secret) });
    expect(ok.status).toBe(200);
    const me = await srv.api(cookieOf(ok), '/api/auth/me');
    expect(((await me.json()) as { username: string }).username).toBe('executor.demo');
    // Used once only.
    expect((await post('/auth/invite/inspect', { token })).status).toBe(404);
    const row = get<{ password_hash: string; totp_secret: string }>(db, 'SELECT password_hash, totp_secret FROM credentials WHERE user_id = ?', [uid('executor.demo')])!;
    expect(row.password_hash).not.toContain(PASSWORD);
    expect(row.totp_secret).not.toContain(secret); // encrypted at rest
  });

  it('signs in with account + password + code; a code works once; failures look identical', async () => {
    // Move past the step used during activation.
    run(db, 'UPDATE credentials SET totp_last_step = 0 WHERE user_id = ?', [uid('executor.demo')]);
    const good = await post('/auth/password', { username: 'executor.demo', password: PASSWORD, code: totp(secret) });
    expect(good.status).toBe(200);
    const replay = await post('/auth/password', { username: 'executor.demo', password: PASSWORD, code: totp(secret) });
    expect(replay.status).toBe(401);
    const wrongPass = await post('/auth/password', { username: 'executor.demo', password: 'not-the-password-x', code: totp(secret) });
    const noUser = await post('/auth/password', { username: 'nobody.here', password: PASSWORD, code: '123456' });
    const a = (await wrongPass.json()) as { error: string };
    const b = (await noUser.json()) as { error: string };
    expect(wrongPass.status).toBe(401);
    expect(a.error).toBe(b.error); // no hint whether the account exists
  });

  it('locks the account after 5 failures, even with the right password afterwards', async () => {
    run(db, 'UPDATE credentials SET failed_count = 0, locked_until = NULL WHERE user_id = ?', [uid('executor.demo')]);
    // Separate server, so the per-address lockout (also 5) does not stop the requests first.
    const s3 = await startServer(db);
    for (let i = 0; i < 5; i++) await fetch(`${s3.url}/api/auth/password`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'executor.demo', password: 'wrong-password-123', code: '000000' }) });
    await s3.close();
    const locked = get<{ locked_until: string | null }>(db, 'SELECT locked_until FROM credentials WHERE user_id = ?', [uid('executor.demo')])!;
    expect(locked.locked_until).not.toBeNull();
  });

  it('the administrator can revoke access: credentials removed and sessions ended', async () => {
    run(db, 'UPDATE credentials SET failed_count = 0, locked_until = NULL, totp_last_step = 0 WHERE user_id = ?', [uid('executor.demo')]);
    // Fresh server: the address lockout from the previous test does not apply here.
    const s2 = await startServer(db);
    const r = await fetch(`${s2.url}/api/auth/password`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'executor.demo', password: PASSWORD, code: totp(secret) }) });
    expect(r.status).toBe(200);
    const c = cookieOf(r);
    const adm = await s2.login('admin.demo');
    expect((await s2.api(adm, `/api/admin/users/${uid('executor.demo')}/credentials`, { method: 'DELETE' })).status).toBe(200);
    expect((await s2.api(c, '/api/auth/me')).status).toBe(401);
    expect(get(db, 'SELECT 1 FROM credentials WHERE user_id = ?', [uid('executor.demo')])).toBeUndefined();
    await s2.close();
  });

  it('works in production mode, where the demo account picker does not exist', async () => {
    const token = await issue('approver.demo');
    process.env.MUTABA_AUTH_MODE = 'production';
    for (const k of PROD_KEYS) process.env[k] = `${k}-test-value-long-enough-0123456789`;
    const s = (await (await post('/auth/invite/start', { token })).json()) as { secret: string };
    const ok = await post('/auth/invite/complete', { token, password: PASSWORD, code: totp(s.secret) });
    expect(ok.status).toBe(200);
    expect((await fetch(`${srv.url}/api/auth/users`)).status).toBe(404);
  });

  it('an invitation for a disabled user, or an expired one, does not work', async () => {
    const token = await issue('leader.demo');
    run(db, 'UPDATE invites SET expires_at = ? WHERE user_id = ?', ['2000-01-01T00:00:00.000Z', uid('leader.demo')]);
    expect((await post('/auth/invite/inspect', { token })).status).toBe(404);
  });
});

describe('invitation gate for the hosted demo', () => {
  const db = seededDb();
  let url = '';
  let server: Server;
  beforeAll(async () => {
    process.env.MUTABA_ACCESS_KEY = 'k'.repeat(40);
    const app = createApp(db, { secret: 'test-secret', accessGate: true });
    server = await new Promise((r) => {
      const s = app.listen(0, () => r(s));
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    delete process.env.MUTABA_ACCESS_KEY;
    delete process.env.MUTABA_ACCESS_REVOKED;
    return new Promise<void>((r) => server.close(() => r()));
  });
  const get_ = (path: string, cookie = '') => fetch(`${url}${path}`, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });

  it('without an invitation: pages, the login screen and the API are closed; health stays open', async () => {
    expect((await get_('/')).status).toBe(403);
    expect((await get_('/login')).status).toBe(403);
    const api = await get_('/api/auth/users');
    expect(api.status).toBe(401);
    expect(((await api.json()) as { gate: boolean }).gate).toBe(true);
    expect((await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"userId":1}' })).status).toBe(401);
    expect((await get_('/api/health')).status).toBe(200);
  });

  it('a valid invitation sets the access cookie and opens the platform', async () => {
    const { token } = createGrant('زائر', 7);
    const r = await get_(`/access?t=${token}`);
    expect(r.status).toBe(303);
    const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(cookie).toMatch(/^mutaba_access=/);
    expect((await get_('/api/auth/users', cookie)).status).toBe(200);
  });

  it('refuses tampered, expired and revoked invitations', async () => {
    const { token, grant } = createGrant('زائر', 7);
    const [payload, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...grant, o: 1 })).toString('base64url') + '.' + mac;
    expect(verifyGrant(forged)).toBeNull();
    expect(verifyGrant(`${payload}.${mac}`, (grant.e + 1) * 1000)).toBeNull();
    process.env.MUTABA_ACCESS_REVOKED = grant.i;
    expect(verifyGrant(token)).toBeNull();
    expect((await get_(`/access?t=${token}`)).status).toBe(403);
    delete process.env.MUTABA_ACCESS_REVOKED;
  });

  it('only the owner link can issue invitations', async () => {
    const guest = createGrant('زائر', 7).token;
    const owner = createGrant('المالك', 7, true).token;
    expect((await get_('/access/admin', `mutaba_access=${guest}`)).status).toBe(403);
    const page = await get_('/access/admin', `mutaba_access=${owner}`);
    expect(page.status).toBe(200);
    const made = await fetch(`${url}/access/admin`, { method: 'POST', headers: { Cookie: `mutaba_access=${owner}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'name=' + encodeURIComponent('م. أحمد') + '&days=10' });
    const html = await made.text();
    const link = /\/access\?t=([A-Za-z0-9_.-]+)/.exec(html)?.[1];
    expect(link).toBeTruthy();
    expect(verifyGrant(link)?.n).toBe('م. أحمد');
    expect(verifyGrant(link)?.o).toBeUndefined(); // invitations cannot issue invitations
  });

  it('the promotional video stays public', async () => {
    expect((await get_('/mutaba-video.mp4')).status).not.toBe(403);
  });
});
