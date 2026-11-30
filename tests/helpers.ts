import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../server/app';
import { loadAuthUser } from '../server/auth/session';
import { get, openDb, type DB } from '../server/db/connection';
import { seed } from '../server/db/seed';
import { makeCtx, makeListQuery, type Ctx, type ListQuery } from '../server/repositories/common';

process.env.MUTABA_TODAY = process.env.MUTABA_TODAY ?? '2026-11-29';

export function seededDb(): DB {
  const db = openDb(':memory:');
  seed(db);
  return db;
}

export function ctxFor(db: DB, username: string): Ctx {
  const row = get<{ id: number }>(db, 'SELECT id FROM users WHERE username = ?', [username]);
  if (!row) throw new Error(`no user ${username}`);
  return makeCtx(db, loadAuthUser(db, row.id)!);
}

export function lq(ctx: Ctx, o: Partial<ListQuery> = {}): ListQuery {
  return makeListQuery(ctx.today, { pageSize: 500, ...o });
}

export interface TestServer {
  url: string;
  close: () => Promise<void>;
  login: (username: string) => Promise<string>;
  api: (cookie: string, path: string, init?: RequestInit) => Promise<Response>;
}

export async function startServer(db: DB): Promise<TestServer> {
  const app = createApp(db, { secret: 'test-secret' });
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  return {
    url,
    close: () => new Promise((r) => server.close(() => r())),
    async login(username: string) {
      const u = get<{ id: number }>(db, 'SELECT id FROM users WHERE username = ?', [username])!;
      const res = await fetch(`${url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: u.id }),
      });
      const setCookie = res.headers.get('set-cookie') ?? '';
      return setCookie.split(';')[0]!;
    },
    api(cookie: string, path: string, init: RequestInit = {}) {
      return fetch(`${url}${path}`, {
        ...init,
        headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(init.headers ?? {}) },
      });
    },
  };
}
