import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { auditHead, verifyAuditChain } from '../server/audit/chain';
import { writeAudit } from '../server/audit/audit';
import { all, openDb, run } from '../server/db/connection';
import { seed } from '../server/db/seed';
import { toEcs } from '../server/security/events';
import { depsFromEnv, FakeTelegramTransport } from '../server/telegram/transport';
import { ctxFor, seededDb, startServer, type TestServer } from './helpers';

const work = mkdtempSync(join(tmpdir(), 'mutaba-mon-'));
const logFile = join(work, 'security.jsonl');
afterAll(() => rmSync(work, { recursive: true, force: true }));
afterEach(() => {
  delete process.env.MUTABA_SECURITY_LOG;
  delete process.env.MUTABA_AUTH_MODE;
  delete process.env.TELEGRAM_DETAIL;
});
const events = () => readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, any>);

/** A database whose audit triggers we can bypass to simulate an attacker with direct file access. */
function tamperableDb() {
  const db = openDb(join(work, `t-${Math.random().toString(36).slice(2)}.db`));
  seed(db);
  return db;
}
const asAttacker = (db: ReturnType<typeof openDb>, fn: () => void) => {
  db.exec('DROP TRIGGER audit_log_no_update; DROP TRIGGER audit_log_no_delete;');
  fn();
};

describe('tamper-evident audit log (M5)', () => {
  it('every new row is chained, and an untouched log verifies', () => {
    const db = seededDb();
    const r = verifyAuditChain(db);
    expect(r.ok).toBe(true);
    expect(r.unchained).toBe(0);
    expect(r.checked).toBe(r.total);
    expect(auditHead(db)?.id).toBe(r.lastId);
  });

  it('detects a changed row', () => {
    const db = tamperableDb();
    const target = all<{ id: number }>(db, 'SELECT id FROM audit_log ORDER BY id LIMIT 1 OFFSET 20')[0]!.id;
    asAttacker(db, () => run(db, "UPDATE audit_log SET user_name = 'شخص آخر' WHERE id = ?", [target]));
    expect(verifyAuditChain(db).brokenAt).toEqual({ id: target, reason: 'content_changed' });
  });

  it('detects a deleted row', () => {
    const db = tamperableDb();
    const target = all<{ id: number }>(db, 'SELECT id FROM audit_log ORDER BY id LIMIT 1 OFFSET 20')[0]!.id;
    asAttacker(db, () => run(db, 'DELETE FROM audit_log WHERE id = ?', [target]));
    expect(verifyAuditChain(db).brokenAt?.reason).toBe('link_broken');
  });

  it('a forged row cannot be chained without the key', () => {
    const db = tamperableDb();
    const head = auditHead(db)!;
    run(db, "INSERT INTO audit_log (at, user_name, record_type, action, sites_json, prev_hash, hash) VALUES ('2026-01-01', 'مزوّر', 'user', 'update', '[]', ?, ?)", [head.hash, 'f'.repeat(64)]);
    expect(verifyAuditChain(db).brokenAt?.reason).toBe('content_changed');
  });

  it('rows from before the chain existed are reported, not hidden', () => {
    const db = tamperableDb();
    // Simulate an older database: the first rows carry no hash.
    asAttacker(db, () => {
      run(db, 'UPDATE audit_log SET hash = NULL, prev_hash = NULL WHERE id <= 5');
      run(db, "UPDATE audit_log SET prev_hash = 'genesis' WHERE id = 6");
    });
    const r = verifyAuditChain(db);
    expect(r.unchained).toBe(5);
    expect(r.ok).toBe(false); // row 6 was chained to row 5's hash, which is gone
  });
});

describe('security event log for the SIEM (M5)', () => {
  let srv: TestServer;
  const db = seededDb();
  beforeAll(async () => {
    srv = await startServer(db);
  });
  afterAll(async () => {
    await srv.close();
  });

  it('uses Elastic Common Schema field names', () => {
    const e = toEcs({ action: 'login_denied', category: 'authentication', outcome: 'failure', ip: '10.0.0.1', user: { id: 3, role: 'supervisor' } }, new Date('2026-12-05T00:00:00Z'));
    expect(e).toMatchObject({ '@timestamp': '2026-12-05T00:00:00.000Z', event: { kind: 'event', category: ['authentication'], action: 'login_denied', outcome: 'failure' }, source: { ip: '10.0.0.1' }, user: { id: '3', roles: ['supervisor'] } });
  });

  it('records sign-ins, failed sign-ins, CSRF refusals, permission refusals and user changes', async () => {
    process.env.MUTABA_SECURITY_LOG = logFile;
    const cookie = await srv.login('executor.demo');
    await fetch(`${srv.url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: 99999 }) });
    await srv.api(cookie, '/api/alerts/read', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' });
    expect((await srv.api(cookie, '/api/admin/users')).status).toBe(403);
    const admin = ctxFor(db, 'admin.demo');
    const { updateUser } = await import('../server/repositories/admin');
    const leader = all<{ id: number }>(db, "SELECT id FROM users WHERE username = 'leader.demo'")[0]!.id;
    updateUser(admin, leader, { title: 'لقب تجريبي' });
    const actions = events().map((e) => e.event.action);
    expect(actions).toEqual(expect.arrayContaining(['login', 'login_denied', 'csrf_blocked', 'access_denied', 'user_update']));
    const denied = events().find((e) => e.event.action === 'access_denied')!;
    expect(denied.url.path).toBe('/api/admin/users');
    expect(denied.user.roles).toEqual(['executor']);
    // User changes record which fields changed, never the values.
    expect(JSON.stringify(events().find((e) => e.event.action === 'user_update'))).not.toContain('لقب تجريبي');
  });

  it('never carries national IDs', () => {
    process.env.MUTABA_SECURITY_LOG = logFile;
    writeAudit(seededDb(), null, { recordType: 'session', recordId: null, action: 'login_denied', after: { national_id_last4: '9999', reason: 'unmapped' }, source: 'security' });
    expect(readFileSync(logFile, 'utf8')).not.toMatch(/\d{10}/);
  });
});

describe('Telegram in production (M3)', () => {
  it('messages are always minimal in production, whatever TELEGRAM_DETAIL says', () => {
    const db = seededDb();
    process.env.TELEGRAM_DETAIL = 'full';
    expect(depsFromEnv(db, new FakeTelegramTransport()).detail).toBe('full');
    process.env.MUTABA_AUTH_MODE = 'production';
    expect(depsFromEnv(db, new FakeTelegramTransport()).detail).toBe('minimal');
  });
});
