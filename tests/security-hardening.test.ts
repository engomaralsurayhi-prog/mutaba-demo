import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { all, get } from '../server/db/connection';
import { toCsv } from '../server/lib/csv';
import { UPLOAD_DIR } from '../server/repositories/attachments';
import { LoginLockout, RateLimiter } from '../server/security/limits';
import { seededDb, startServer, type TestServer } from './helpers';

const db = seededDb();
let srv: TestServer;
beforeAll(async () => {
  srv = await startServer(db);
});
afterAll(async () => {
  await srv.close();
});

describe('rate limits and sign-in lockout (security review H3)', () => {
  it('a fixed-window limiter refuses past the limit and resets after the window', () => {
    const l = new RateLimiter(3, 1000);
    expect([l.hit('k', 0), l.hit('k', 1), l.hit('k', 2)]).toEqual([0, 0, 0]);
    expect(l.hit('k', 3)).toBeGreaterThan(0);
    expect(l.hit('other', 3)).toBe(0);
    expect(l.hit('k', 1001)).toBe(0);
  });

  it('locks an address after repeated failures, and success clears the counter', () => {
    const lo = new LoginLockout();
    for (let i = 0; i < lo.maxFailures - 1; i++) expect(lo.fail('1.1.1.1', 0)).toBe(false);
    lo.succeed('1.1.1.1');
    expect(lo.lockedFor('1.1.1.1', 0)).toBe(0);
    for (let i = 0; i < lo.maxFailures; i++) lo.fail('1.1.1.1', 0);
    expect(lo.lockedFor('1.1.1.1', 0)).toBeGreaterThan(0);
    expect(lo.lockedFor('1.1.1.1', lo.lockMs + 1)).toBe(0);
  });

  it('repeated failed sign-ins over HTTP lock the address (429) and are audited', async () => {
    const fail = () => fetch(`${srv.url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: 999999 }) });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await fail()).status);
    expect(statuses.slice(0, 5).every((s) => s === 400)).toBe(true);
    const locked = await fail();
    expect(locked.status).toBe(429);
    expect(locked.headers.get('retry-after')).toBeTruthy();
    expect(all(db, "SELECT id FROM audit_log WHERE action = 'login_denied'").length).toBeGreaterThanOrEqual(5);
    expect(get(db, "SELECT id FROM audit_log WHERE action = 'login_locked'")).toBeDefined();
  });
});

describe('fresh server for CSRF, headers and attachments', () => {
  let s: TestServer;
  let cookie = '';
  beforeAll(async () => {
    s = await startServer(db);
    cookie = await s.login('supervisor.all');
  });
  afterAll(async () => {
    await s.close();
  });

  it('refuses writes from another origin (CSRF) and audits them; same-origin writes pass', async () => {
    const evil = await s.api(cookie, '/api/alerts/read', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' });
    expect(evil.status).toBe(403);
    const cross = await s.api(cookie, '/api/alerts/read', { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' }, body: '{}' });
    expect(cross.status).toBe(403);
    expect(get(db, "SELECT id FROM audit_log WHERE action = 'csrf_blocked'")).toBeDefined();
    const own = await s.api(cookie, '/api/auth/me', { headers: { Origin: s.url } });
    expect(own.status).toBe(200);
    const ownWrite = await s.api(cookie, '/api/auth/logout', { method: 'POST', headers: { Origin: s.url } });
    expect(ownWrite.status).not.toBe(403);
    cookie = await s.login('supervisor.all');
  });

  it('sends a strict Content-Security-Policy and anti-framing headers', async () => {
    const r = await fetch(`${s.url}/api/auth/config`);
    const csp = r.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });

  describe('attachments (security review M3)', () => {
    const txId = () => get<{ id: number }>(db, 'SELECT id FROM transactions ORDER BY id LIMIT 1')!.id;
    const upload = (name: string, bytes: Buffer | string, type = 'application/octet-stream') => {
      const fd = new FormData();
      fd.set('record_type', 'transaction');
      fd.set('record_id', String(txId()));
      fd.set('file', new Blob([bytes], { type }), name);
      return fetch(`${s.url}/api/attachments`, { method: 'POST', headers: { Cookie: cookie }, body: fd });
    };
    const created: string[] = [];
    afterAll(() => {
      for (const n of created) rmSync(resolve(UPLOAD_DIR, n), { force: true });
    });

    it('refuses legacy macro-capable Office formats', async () => {
      expect((await upload('old.doc', 'x')).status).toBe(400);
      expect((await upload('old.xls', 'x')).status).toBe(400);
    });

    it('refuses content that does not match its extension', async () => {
      expect((await upload('fake.pdf', 'MZ\x90\x00 not a pdf')).status).toBe(400);
      expect((await upload('page.txt', '<html><script>alert(1)</script>')).status).toBe(400);
      expect((await upload('bin.png', '%PDF-1.4')).status).toBe(400);
    });

    it('serves files with the type of their extension, not the uploader-supplied one, as a sandboxed download', async () => {
      const r = await upload('تقرير.pdf', '%PDF-1.4\n%test\n', 'text/html');
      expect(r.status).toBe(201);
      const { id } = (await r.json()) as { id: number };
      created.push(get<{ stored_name: string }>(db, 'SELECT stored_name FROM attachments WHERE id = ?', [id])!.stored_name);
      const d = await s.api(cookie, `/api/attachments/${id}`);
      expect(d.status).toBe(200);
      expect(d.headers.get('content-type')).toContain('application/pdf');
      expect(d.headers.get('content-disposition')).toMatch(/^attachment;/);
      expect(d.headers.get('content-security-policy')).toContain('sandbox');
    });
  });
});

describe('list inputs and CSV export (security review L1, L2)', () => {
  it('ignores sort keys that are object prototype names', async () => {
    const s = await startServer(db);
    const c = await s.login('supervisor.all');
    for (const sort of ['constructor', '__proto__', 'toString']) {
      expect((await s.api(c, `/api/transactions?sort=${sort}`)).status).toBe(200);
    }
    const r = await s.api(c, '/api/transactions?pageSize=2.5&page=1.7');
    expect(r.status).toBe(200);
    const body = (await r.json()) as { rows: unknown[] };
    expect(body.rows.length).toBeLessThanOrEqual(2);
    await s.close();
  });

  it('neutralises spreadsheet formula prefixes including tab and carriage return', () => {
    const csv = toCsv([{ header: 'v', value: (r: { v: string }) => r.v }], [{ v: '\t=cmd' }, { v: '\r=cmd' }, { v: '=1+1' }, { v: '-5' }]);
    expect(csv).toContain("'\t=cmd");
    expect(csv).toContain("'\r=cmd");
    expect(csv).toContain("'=1+1");
    expect(csv).toMatch(/(^|\n)-5(\r?\n|$)/);
  });
});
