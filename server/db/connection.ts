import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { DatabaseSync as DatabaseSyncType, SQLInputValue } from 'node:sqlite';
import { migrate } from './schema';

// Loaded through createRequire so that bundlers/test runners never rewrite the `node:` specifier.
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');

export type DB = DatabaseSyncType;
export type Param = SQLInputValue;

export const DATA_DIR = resolve(process.cwd(), 'data');
export const DEFAULT_DB_PATH = resolve(DATA_DIR, 'mutaba.db');

export function openDb(path: string = DEFAULT_DB_PATH): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

export function all<T>(db: DB, sql: string, params: Param[] = []): T[] {
  return db.prepare(sql).all(...params) as unknown as T[];
}

export function get<T>(db: DB, sql: string, params: Param[] = []): T | undefined {
  return db.prepare(sql).get(...params) as unknown as T | undefined;
}

export function run(db: DB, sql: string, params: Param[] = []): { changes: number; id: number } {
  const r = db.prepare(sql).run(...params);
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
}

export function scalar(db: DB, sql: string, params: Param[] = []): number {
  const row = db.prepare(sql).get(...params) as Record<string, unknown> | undefined;
  if (!row) return 0;
  const v = Object.values(row)[0];
  return v == null ? 0 : Number(v);
}

/** Runs `fn` inside a transaction (BEGIN IMMEDIATE / COMMIT / ROLLBACK). Nested calls join the outer one. */
const txDepth = new WeakMap<DB, number>();
export function tx<T>(db: DB, fn: () => T): T {
  const depth = txDepth.get(db) ?? 0;
  if (depth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  txDepth.set(db, 1);
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    txDepth.set(db, 0);
  }
}
