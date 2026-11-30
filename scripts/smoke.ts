/**
 * Smoke test: boots the real server against data/mutaba.db (seeding if empty), logs in as
 * each demo user and hits the main API endpoints. Exits non-zero on any unexpected status.
 * Usage: npm run smoke   (or: tsx scripts/smoke.ts --url http://localhost:4173 to test a running server)
 */
import { resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app';
import { DEFAULT_DB_PATH, all, openDb, scalar } from '../server/db/connection';
import { seed } from '../server/db/seed';

async function main() {
  const urlArg = process.argv.indexOf('--url');
  let base = urlArg > 0 ? process.argv[urlArg + 1]! : '';
  let close = async () => {};
  const db = openDb(DEFAULT_DB_PATH);
  if (scalar(db, 'SELECT COUNT(*) FROM users') === 0) seed(db);
  if (!base) {
    const app = createApp(db, { staticDir: resolve(process.cwd(), 'dist', 'client') });
    const server = await new Promise<import('node:http').Server>((r) => {
      const s = app.listen(0, () => r(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => new Promise((r) => server.close(() => r()));
  }
  const users = all<{ id: number; username: string; role: string }>(db, 'SELECT id, username, role FROM users WHERE active = 1 ORDER BY id');
  const yTx = all<{ id: number }>(db, `SELECT id FROM transactions WHERE site_id = 'Y' LIMIT 1`)[0]?.id;
  let failures = 0;
  const check = (label: string, ok: boolean, extra = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? `  — ${extra}` : ''}`);
    if (!ok) failures++;
  };

  const health = await fetch(`${base}/api/health`);
  check('GET /api/health', health.status === 200);
  check('GET /api/transactions without session → 401', (await fetch(`${base}/api/transactions`)).status === 401);

  for (const u of users) {
    const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: u.id }) });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    check(`login ${u.username} (${u.role})`, login.status === 200);
    const get = (p: string) => fetch(`${base}${p}`, { headers: { Cookie: cookie } });
    const expectations: [string, number[]][] = [
      ['/api/auth/me', [200]],
      ['/api/dashboard', [200]],
      ['/api/my-work', [200]],
      ['/api/transactions', u.role === 'executor' || ['leader', 'supervisor', 'approver', 'admin'].includes(u.role) ? [200] : [403]],
      ['/api/deliverables', u.role === 'executor' ? [403] : [200]],
      ['/api/observations', [200]],
      ['/api/attendance?kpi=today_all', u.role === 'executor' ? [403] : [200]],
      ['/api/coverage', u.role === 'executor' ? [403] : [200]],
      ['/api/facts', ['leader', 'supervisor', 'approver'].includes(u.role) ? [200] : [403]],
      ['/api/alerts', [200]],
      ['/api/reports/weekly', [200]],
      ['/api/audit', u.role === 'executor' ? [403] : [200]],
      ['/api/admin/users', u.role === 'admin' ? [200] : [403]],
      ['/api/transactions?format=csv', [200]],
      ['/api/telegram/status', [200]],
      ['/api/telegram/admin-links', u.role === 'admin' ? [200] : [403]],
    ];
    for (const [path, ok] of expectations) {
      const r = await get(path);
      let extra = `${r.status}`;
      if (r.status === 200 && r.headers.get('content-type')?.includes('json')) {
        const body = (await r.json()) as { total?: number; groups?: unknown[] };
        if (typeof body.total === 'number') extra += ` total=${body.total}`;
        if (Array.isArray(body.groups)) extra += ` groups=${body.groups.length}`;
      }
      check(`  ${u.username} GET ${path}`, ok.includes(r.status), extra);
    }
    if (u.username === 'supervisor.x' && yTx) {
      const r = await get(`/api/transactions/${yTx}`);
      check(`  supervisor.x GET out-of-scope /api/transactions/${yTx} → 404`, r.status === 404, String(r.status));
    }
    if (u.username === 'supervisor.all') {
      const awaiting = all<{ id: number }>(db, `SELECT id FROM deliverables WHERE status = 'awaiting_approval' LIMIT 1`)[0];
      if (awaiting) {
        const r = await fetch(`${base}/api/deliverables/${awaiting.id}/actions/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ decision: 'smoke' }),
        });
        check('  supervisor.all approve deliverable → 403', r.status === 403, String(r.status));
      }
    }
  }

  const index = await fetch(`${base}/`);
  check('GET / (built client)', index.status === 200 || index.status === 404, index.status === 404 ? 'client not built — run npm run build' : String(index.status));

  await close();
  db.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll smoke checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
