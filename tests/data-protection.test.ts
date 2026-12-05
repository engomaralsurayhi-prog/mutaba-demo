import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sessionSecret } from '../server/auth/session';
import { createBackup, openBackup, restoreBackup, verifyBackup } from '../server/backup';
import { get, openDb, scalar } from '../server/db/connection';
import { seed } from '../server/db/seed';
import { saveAttachment, UPLOAD_DIR } from '../server/repositories/attachments';
import { clamdInstream, scanUpload } from '../server/security/scan';
import { dataKey, decrypt, encrypt, missingProductionSecrets } from '../server/security/secrets';
import { ctxFor, seededDb, startServer, type TestServer } from './helpers';

const ENV_KEYS = ['MUTABA_AUTH_MODE', 'MUTABA_SECRET', 'MUTABA_NID_KEY', 'MUTABA_FILE_KEY', 'MUTABA_BACKUP_KEY', 'MUTABA_AUDIT_KEY', 'MUTABA_CLAMAV_HOST', 'MUTABA_CLAMAV_PORT'];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of ENV_KEYS) if (saved[k] === undefined) delete process.env[k];
  else process.env[k] = saved[k];
});

describe('secrets come from the vault in production (H4)', () => {
  it('lists missing production secrets by name and refuses file-based keys', () => {
    process.env.MUTABA_AUTH_MODE = 'production';
    for (const k of ['MUTABA_SECRET', 'MUTABA_NID_KEY', 'MUTABA_FILE_KEY', 'MUTABA_BACKUP_KEY', 'MUTABA_AUDIT_KEY']) delete process.env[k];
    expect(missingProductionSecrets()).toEqual(['MUTABA_SECRET', 'MUTABA_NID_KEY', 'MUTABA_FILE_KEY', 'MUTABA_BACKUP_KEY', 'MUTABA_AUDIT_KEY']);
    expect(() => sessionSecret()).toThrow(/MUTABA_SECRET/);
    expect(() => dataKey('MUTABA_FILE_KEY')).toThrow(/MUTABA_FILE_KEY/);
    process.env.MUTABA_SECRET = 'short';
    expect(missingProductionSecrets()).toContain('MUTABA_SECRET'); // too short counts as missing
  });

  it('derives a separate key per purpose', () => {
    expect(dataKey('MUTABA_FILE_KEY').equals(dataKey('MUTABA_BACKUP_KEY'))).toBe(false);
    expect(dataKey('MUTABA_FILE_KEY')).toHaveLength(32);
  });
});

describe('AES-256-GCM envelope', () => {
  const key = dataKey('MUTABA_FILE_KEY');
  it('round-trips, and rejects tampering, a moved file, or a wrong key', () => {
    const sealed = encrypt(key, Buffer.from('سرّي'), 'file-a');
    expect(sealed.includes(Buffer.from('سرّي'))).toBe(false);
    expect(decrypt(key, sealed, 'file-a').toString()).toBe('سرّي');
    const bad = Buffer.from(sealed);
    bad[bad.length - 1]! ^= 1;
    expect(() => decrypt(key, bad, 'file-a')).toThrow();
    expect(() => decrypt(key, sealed, 'file-b')).toThrow();
    expect(() => decrypt(dataKey('MUTABA_BACKUP_KEY'), sealed, 'file-a')).toThrow();
  });
});

/** Minimal clamd speaking INSTREAM: flags any stream containing the marker. */
function fakeClamd(): Promise<Server> {
  return new Promise((r) => {
    const s = createServer((sock) => {
      let buf = Buffer.alloc(0);
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        if (buf.subarray(buf.length - 4).equals(Buffer.alloc(4))) {
          const infected = buf.includes(Buffer.from('EICAR-MARKER'));
          sock.end(infected ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
        }
      });
    });
    s.listen(0, '127.0.0.1', () => r(s));
  });
}

describe('malware scanning (M2)', () => {
  const db = seededDb();
  let clamd: Server;
  let port = 0;
  beforeAll(async () => {
    clamd = await fakeClamd();
    port = (clamd.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => clamd.close(() => r())));
  const txId = () => get<{ id: number }>(db, 'SELECT id FROM transactions ORDER BY id LIMIT 1')!.id;
  const input = (data: string) => ({ recordType: 'transaction', recordId: txId(), stage: null, filename: 'ملف.txt', mime: 'text/plain', data: Buffer.from(data) });

  it('speaks the clamd INSTREAM protocol', async () => {
    expect(await clamdInstream('127.0.0.1', port, Buffer.from('hello'))).toEqual({ status: 'clean' });
    expect(await clamdInstream('127.0.0.1', port, Buffer.from('x EICAR-MARKER x'))).toEqual({ status: 'infected', signature: 'Eicar-Test-Signature' });
  });

  it('blocks an infected file, writes nothing, and audits a security event', async () => {
    process.env.MUTABA_CLAMAV_HOST = '127.0.0.1';
    process.env.MUTABA_CLAMAV_PORT = String(port);
    const before = scalar(db, 'SELECT COUNT(*) FROM attachments');
    await expect(saveAttachment(ctxFor(db, 'supervisor.all'), input('EICAR-MARKER'))).rejects.toThrow(/برمجية ضارة/);
    expect(scalar(db, 'SELECT COUNT(*) FROM attachments')).toBe(before);
    expect(get(db, "SELECT id FROM audit_log WHERE action = 'upload_blocked'")).toBeDefined();
    const ok = await saveAttachment(ctxFor(db, 'supervisor.all'), input('clean text'));
    const row = get<{ scan_status: string; stored_name: string }>(db, 'SELECT scan_status, stored_name FROM attachments WHERE id = ?', [ok.id])!;
    expect(row.scan_status).toBe('clean');
    rmSync(resolve(UPLOAD_DIR, row.stored_name), { force: true });
  });

  it('fails closed in production: no scanner, or scanner down → upload refused (503)', async () => {
    process.env.MUTABA_AUTH_MODE = 'production';
    delete process.env.MUTABA_CLAMAV_HOST;
    expect(await scanUpload(Buffer.from('x'))).toEqual({ status: 'unavailable' });
    process.env.MUTABA_CLAMAV_HOST = '127.0.0.1';
    process.env.MUTABA_CLAMAV_PORT = '1'; // nothing listens
    expect(await scanUpload(Buffer.from('x'))).toEqual({ status: 'unavailable' });
    await expect(saveAttachment(ctxFor(db, 'supervisor.all'), input('x'), async () => ({ status: 'unavailable' }))).rejects.toMatchObject({ status: 503 });
  });

  it('demo mode without a scanner accepts the file and records it as not scanned', async () => {
    delete process.env.MUTABA_CLAMAV_HOST;
    expect(await scanUpload(Buffer.from('x'))).toEqual({ status: 'skipped' });
  });
});

describe('attachments are encrypted on disk (H4)', () => {
  const db = seededDb();
  let srv: TestServer;
  beforeAll(async () => {
    srv = await startServer(db);
  });
  afterAll(async () => {
    await srv.close();
  });

  it('stores ciphertext under a random name with no extension, and downloads the original bytes', async () => {
    const cookie = await srv.login('supervisor.all');
    const content = 'محضر اجتماع — نص سري للاختبار';
    const fd = new FormData();
    fd.set('record_type', 'transaction');
    fd.set('record_id', String(get<{ id: number }>(db, 'SELECT id FROM transactions ORDER BY id LIMIT 1')!.id));
    fd.set('file', new Blob([content], { type: 'text/plain' }), 'محضر.txt');
    const r = await fetch(`${srv.url}/api/attachments`, { method: 'POST', headers: { Cookie: cookie }, body: fd });
    expect(r.status).toBe(201);
    const { id } = (await r.json()) as { id: number };
    const row = get<{ stored_name: string; encrypted: number; scan_status: string }>(db, 'SELECT stored_name, encrypted, scan_status FROM attachments WHERE id = ?', [id])!;
    expect(row.encrypted).toBe(1);
    expect(row.scan_status).toBe('skipped');
    expect(row.stored_name).not.toMatch(/\./);
    const onDisk = readFileSync(resolve(UPLOAD_DIR, row.stored_name));
    expect(onDisk.includes(Buffer.from(content))).toBe(false);
    const d = await srv.api(cookie, `/api/attachments/${id}`);
    expect(d.headers.get('content-type')).toContain('text/plain');
    expect(await d.text()).toBe(content);
    rmSync(resolve(UPLOAD_DIR, row.stored_name), { force: true });
  });
});

describe('encrypted backups (H4)', () => {
  const work = mkdtempSync(join(tmpdir(), 'mutaba-test-bk-'));
  const dbPath = join(work, 'live.db');
  const uploads = join(work, 'uploads');
  const out = join(work, 'backups');
  beforeAll(() => {
    const db = openDb(dbPath);
    seed(db);
    db.close();
    mkdirSync(uploads);
    writeFileSync(join(uploads, 'f1'), encrypt(dataKey('MUTABA_FILE_KEY'), Buffer.from('مرفق'), 'f1'));
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it('creates an encrypted backup that passes a full restore test', async () => {
    const r = await createBackup({ dbPath, uploadDir: uploads, outDir: out });
    expect(existsSync(r.file)).toBe(true);
    const raw = readFileSync(r.file);
    expect(raw.includes(Buffer.from('SQLite format 3'))).toBe(false); // nothing readable inside
    const v = verifyBackup(r.file);
    expect(v.ok).toBe(true);
    expect(v.counts.users).toBeGreaterThan(0);
    expect(v.counts.audit_log).toBeGreaterThan(0);
    expect(v.uploads).toBe(1);
  });

  it('a single changed byte, or the wrong key, makes the backup unreadable', async () => {
    const r = await createBackup({ dbPath, uploadDir: uploads, outDir: join(work, 'b2') });
    const raw = readFileSync(r.file);
    raw[200]! ^= 1;
    const bad = join(work, 'bad.mbk');
    writeFileSync(bad, raw);
    expect(() => openBackup(bad)).toThrow(/المفتاح غير صحيح أو الملف معدّل/);
    process.env.MUTABA_BACKUP_KEY = 'another-key-another-key-another-key-123';
    expect(() => openBackup(r.file)).toThrow();
  });

  it('restores over the live data, keeping the previous data beside it', async () => {
    const r = await createBackup({ dbPath, uploadDir: uploads, outDir: join(work, 'b3') });
    const target = join(work, 'restored', 'mutaba.db');
    mkdirSync(join(work, 'restored'));
    writeFileSync(target, 'old');
    const rep = restoreBackup(r.file, target, join(work, 'restored', 'uploads'));
    expect(rep.ok).toBe(true);
    expect(readdirSync(join(work, 'restored')).some((f) => f.startsWith('mutaba.db.before-restore-'))).toBe(true);
    const db = openDb(target);
    expect(scalar(db, 'SELECT COUNT(*) FROM users')).toBeGreaterThan(0);
    db.close();
    const f1 = readFileSync(join(work, 'restored', 'uploads', 'f1'));
    expect(decrypt(dataKey('MUTABA_FILE_KEY'), f1, 'f1').toString()).toBe('مرفق');
  });

  it('keeps only the newest N backups', async () => {
    const dir = join(work, 'keep');
    for (let i = 0; i < 4; i++) await createBackup({ dbPath, uploadDir: uploads, outDir: dir, keep: 2, now: new Date(Date.UTC(2026, 0, 1 + i)) });
    expect(readdirSync(dir).sort()).toEqual(['mutaba-20260103-000000.mbk', 'mutaba-20260104-000000.mbk']);
  });
});
