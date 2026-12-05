import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { dataKey } from './security/secrets';

/**
 * Encrypted backups (security review H4).
 *
 * One file per backup: "MTBK1" + 12-byte IV + AES-256-GCM ciphertext + 16-byte tag. Inside: a manifest with
 * a SHA-256 of every entry, a consistent snapshot of the database (SQLite online backup, safe while the
 * server runs), and the attachment files (which stay encrypted with the file key — keep MUTABA_FILE_KEY and
 * MUTABA_BACKUP_KEY in the vault; a backup is useless without them).
 */
const MAGIC = Buffer.from('MTBK1');
const AAD = Buffer.from('mutaba-backup-v1');

interface Manifest {
  format: 1;
  created_at: string;
  entries: { name: string; size: number; sha256: string }[];
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function frame(name: string, data: Buffer): Buffer {
  const n = Buffer.from(name, 'utf8');
  const h = Buffer.alloc(4 + n.length + 8);
  h.writeUInt32BE(n.length, 0);
  n.copy(h, 4);
  h.writeBigUInt64BE(BigInt(data.length), 4 + n.length);
  return h;
}

export interface BackupOptions {
  dbPath: string;
  uploadDir: string;
  outDir: string;
  /** How many backups to keep in outDir (oldest removed first). */
  keep?: number;
  now?: Date;
}

export async function createBackup(o: BackupOptions): Promise<{ file: string; entries: number; bytes: number }> {
  const work = mkdtempSync(join(tmpdir(), 'mutaba-bk-'));
  try {
    const snap = join(work, 'mutaba.db');
    const src = new DatabaseSync(o.dbPath, { readOnly: true });
    try {
      await backup(src, snap);
    } finally {
      src.close();
    }
    const files: { name: string; path: string }[] = [{ name: 'mutaba.db', path: snap }];
    if (existsSync(o.uploadDir)) for (const f of readdirSync(o.uploadDir).sort()) {
      const p = join(o.uploadDir, f);
      if (statSync(p).isFile()) files.push({ name: `uploads/${f}`, path: p });
    }
    const loaded = files.map((f) => ({ name: f.name, data: readFileSync(f.path) }));
    const manifest: Manifest = {
      format: 1,
      created_at: (o.now ?? new Date()).toISOString(),
      entries: loaded.map((f) => ({ name: f.name, size: f.data.length, sha256: sha256(f.data) })),
    };

    mkdirSync(o.outDir, { recursive: true });
    const stamp = manifest.created_at.replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const file = resolve(o.outDir, `mutaba-${stamp}.mbk`);
    const partial = `${file}.part`;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', dataKey('MUTABA_BACKUP_KEY'), iv);
    cipher.setAAD(AAD);
    const fd = openSync(partial, 'w', 0o600);
    let bytes = 0;
    const put = (b: Buffer) => {
      bytes += writeSync(fd, b);
    };
    try {
      put(MAGIC);
      put(iv);
      const m = Buffer.from(JSON.stringify(manifest), 'utf8');
      for (const [name, data] of [['manifest.json', m] as const, ...loaded.map((f) => [f.name, f.data] as const)]) {
        put(cipher.update(frame(name, data)));
        put(cipher.update(data));
      }
      put(cipher.final());
      put(cipher.getAuthTag());
    } finally {
      closeSync(fd);
    }
    renameSync(partial, file); // a backup file exists only once complete

    if (o.keep && o.keep > 0) {
      const all = readdirSync(o.outDir).filter((f) => /^mutaba-.*\.mbk$/.test(f)).sort();
      for (const old of all.slice(0, Math.max(0, all.length - o.keep))) rmSync(join(o.outDir, old));
    }
    return { file, entries: loaded.length, bytes };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Decrypts and parses a backup. Throws if the key is wrong or a single byte was changed. */
export function openBackup(file: string): { manifest: Manifest; entries: Map<string, Buffer> } {
  const raw = readFileSync(file);
  if (raw.length < MAGIC.length + 12 + 16 || !raw.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('ليس ملف نسخة احتياطية من «متابعة»');
  const iv = raw.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = raw.subarray(raw.length - 16);
  const d = createDecipheriv('aes-256-gcm', dataKey('MUTABA_BACKUP_KEY'), iv);
  d.setAAD(AAD);
  d.setAuthTag(tag);
  let plain: Buffer;
  try {
    plain = Buffer.concat([d.update(raw.subarray(MAGIC.length + 12, raw.length - 16)), d.final()]);
  } catch {
    throw new Error('تعذر فك التشفير: المفتاح غير صحيح أو الملف معدّل');
  }
  const entries = new Map<string, Buffer>();
  let i = 0;
  while (i < plain.length) {
    const n = plain.readUInt32BE(i);
    const name = plain.subarray(i + 4, i + 4 + n).toString('utf8');
    const size = Number(plain.readBigUInt64BE(i + 4 + n));
    const start = i + 4 + n + 8;
    entries.set(name, plain.subarray(start, start + size));
    i = start + size;
  }
  const m = entries.get('manifest.json');
  if (!m) throw new Error('النسخة لا تحتوي على بيان المحتويات');
  const manifest = JSON.parse(m.toString('utf8')) as Manifest;
  entries.delete('manifest.json');
  return { manifest, entries };
}

export interface VerifyReport {
  ok: boolean;
  created_at: string;
  problems: string[];
  counts: Record<string, number>;
  uploads: number;
}

/** Full restore test without touching the live data: hashes, SQLite integrity check, and row counts. */
export function verifyBackup(file: string): VerifyReport {
  const { manifest, entries } = openBackup(file);
  const problems: string[] = [];
  for (const e of manifest.entries) {
    const data = entries.get(e.name);
    if (!data) problems.push(`مفقود: ${e.name}`);
    else if (data.length !== e.size || sha256(data) !== e.sha256) problems.push(`لا يطابق البصمة: ${e.name}`);
  }
  const counts: Record<string, number> = {};
  const db = entries.get('mutaba.db');
  if (db) {
    const work = mkdtempSync(join(tmpdir(), 'mutaba-vf-'));
    try {
      const p = join(work, 'check.db');
      writeFileSync(p, db);
      const c = new DatabaseSync(p, { readOnly: true });
      try {
        const ic = c.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
        if (ic.integrity_check !== 'ok') problems.push(`سلامة قاعدة البيانات: ${ic.integrity_check}`);
        for (const t of ['users', 'transactions', 'deliverables', 'observations', 'attendance', 'audit_log', 'attachments']) {
          counts[t] = Number((c.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
        }
      } finally {
        c.close();
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  } else problems.push('لا توجد قاعدة بيانات في النسخة');
  return { ok: problems.length === 0, created_at: manifest.created_at, problems, counts, uploads: [...entries.keys()].filter((k) => k.startsWith('uploads/')).length };
}

/**
 * Restores a verified backup over the live data. The server must be stopped. The current data is kept
 * beside it (".before-restore-<time>") rather than deleted.
 */
export function restoreBackup(file: string, dbPath: string, uploadDir: string, now = new Date()): VerifyReport {
  const report = verifyBackup(file);
  if (!report.ok) throw new Error(`النسخة غير سليمة — لم تتم الاستعادة: ${report.problems.join('؛ ')}`);
  const { entries } = openBackup(file);
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) if (existsSync(f)) renameSync(f, `${f}.before-restore-${stamp}`);
  if (existsSync(uploadDir)) renameSync(uploadDir, `${uploadDir}.before-restore-${stamp}`);
  mkdirSync(uploadDir, { recursive: true });
  writeFileSync(dbPath, entries.get('mutaba.db')!);
  for (const [name, data] of entries) if (name.startsWith('uploads/')) writeFileSync(join(uploadDir, basename(name)), data);
  return report;
}
