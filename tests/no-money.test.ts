import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { all } from '../server/db/connection';
import { createAttendance, previewImport } from '../server/repositories/attendance';
import { ctxFor, seededDb, startServer, type TestServer } from './helpers';

const db = seededDb();
let srv: TestServer;
beforeAll(async () => {
  srv = await startServer(db);
});
afterAll(async () => {
  await srv.close();
});

const MONEY_KEY_PARTS = new Set(['amount', 'amounts', 'penalty', 'penalties', 'fine', 'fines', 'fee', 'fees', 'price', 'cost', 'currency', 'money', 'salary', 'deduction', 'sar']);
const MONEY_TEXT = /(ريال|ر\.س|SAR\b|مبلغ|قيمة الغرامة|خصم مالي)/;

function scan(value: unknown, path: string, problems: string[]): void {
  if (Array.isArray(value)) value.forEach((v, i) => scan(v, `${path}[${i}]`, problems));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k.toLowerCase().split(/[_\W]+/).some((p) => MONEY_KEY_PARTS.has(p))) problems.push(`${path}.${k}`);
      scan(v, `${path}.${k}`, problems);
    }
  } else if (typeof value === 'string' && MONEY_TEXT.test(value)) problems.push(`${path} = ${value}`);
}

describe('no money fields anywhere (criterion #14)', () => {
  it('the database schema has no amount/penalty columns', () => {
    const tables = all<{ name: string }>(db, `SELECT name FROM sqlite_master WHERE type = 'table'`);
    for (const t of tables) {
      const cols = all<{ name: string }>(db, `PRAGMA table_info(${t.name})`);
      for (const c of cols) expect(c.name.split('_').some((p) => MONEY_KEY_PARTS.has(p)), `${t.name}.${c.name}`).toBe(false);
    }
  });

  it('no API response exposes money keys or amounts', async () => {
    const users = ['supervisor.all', 'leader.demo', 'approver.demo', 'admin.demo', 'executor.demo', 'supervisor.x'];
    const ids = {
      tx: all<{ id: number }>(db, 'SELECT id FROM transactions ORDER BY id LIMIT 3'),
      dl: all<{ id: number }>(db, 'SELECT id FROM deliverables ORDER BY id LIMIT 3'),
      ob: all<{ id: number }>(db, 'SELECT id FROM observations ORDER BY id LIMIT 3'),
      fact: all<{ id: number }>(db, 'SELECT id FROM facts ORDER BY id'),
    };
    const paths = [
      '/api/auth/me',
      '/api/reference',
      '/api/dashboard?period=all',
      '/api/my-work',
      '/api/alerts',
      '/api/transactions?pageSize=500',
      '/api/deliverables?pageSize=500',
      '/api/observations?pageSize=500',
      '/api/facts?pageSize=500',
      '/api/attendance?pageSize=200',
      '/api/attendance/grid',
      '/api/justifications',
      '/api/employees',
      '/api/coverage',
      '/api/vacancies',
      '/api/audit?pageSize=500',
      '/api/reports',
      '/api/reports/daily',
      '/api/reports/weekly',
      '/api/reports/monthly',
      '/api/reports/facts',
      '/api/admin/users',
      '/api/admin/positions',
      ...ids.tx.map((r) => `/api/transactions/${r.id}`),
      ...ids.dl.map((r) => `/api/deliverables/${r.id}`),
      ...ids.ob.map((r) => `/api/observations/${r.id}`),
      ...ids.fact.map((r) => `/api/facts/${r.id}`),
    ];
    const problems: string[] = [];
    let checked = 0;
    for (const u of users) {
      const cookie = await srv.login(u);
      for (const p of paths) {
        const res = await srv.api(cookie, p);
        if (res.status !== 200) continue; // forbidden/out-of-scope responses carry only an error message
        scan(await res.json(), `${u} ${p}`, problems);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
    expect(problems).toEqual([]);
  });

  it('CSV exports carry no amounts', async () => {
    const cookie = await srv.login('supervisor.all');
    for (const p of ['/api/facts?format=csv', '/api/deliverables?format=csv', '/api/reports/monthly?format=csv']) {
      const text = await (await srv.api(cookie, p)).text();
      expect(MONEY_TEXT.test(text), p).toBe(false);
    }
  });
});

describe('attendance source and absence classification (criterion #9)', () => {
  const sup = ctxFor(db, 'supervisor.all');

  it('manual entries store source and entering user; absences start as pending review', () => {
    const emp = all<{ id: number }>(db, `SELECT id FROM employees WHERE active = 1 AND approval_status = 'approved' AND site_id = 'Z' LIMIT 1`)[0]!;
    // find a date with no existing record
    const used = new Set(all<{ date: string }>(db, 'SELECT date FROM attendance WHERE employee_id = ?', [emp.id]).map((r) => r.date));
    let date = '2026-09-01';
    for (let i = 1; used.has(date); i++) date = `2026-09-${String(i + 1).padStart(2, '0')}`;
    const rec = createAttendance(sup, { employee_id: emp.id, date, status: 'absent' });
    expect(rec.source).toBe('manual');
    expect(rec.entered_by).toBe(sup.user.id);
    expect(rec.review_status).toBe('pending');
  });

  it('no seeded or imported absence is "unjustified" without a reviewer', () => {
    const bad = all(db, `SELECT id FROM attendance WHERE review_status = 'unjustified' AND reviewed_by IS NULL`);
    expect(bad).toEqual([]);
    const missingSource = all(db, `SELECT id FROM attendance WHERE source IS NULL OR entered_by IS NULL`);
    expect(missingSource).toEqual([]);
  });

  it('CSV import preview validates rows before commit', () => {
    const emp = all<{ code: string }>(db, `SELECT code FROM employees WHERE site_id = 'X' AND active = 1 LIMIT 1`)[0]!;
    const csv = ['رقم الموظف,التاريخ,الحالة,وقت الدخول,وقت الخروج', `${emp.code},2026-08-01,حاضر,07:30,15:30`, `UNKNOWN,2026-08-01,حاضر,07:30,15:30`, `${emp.code},2099-01-01,غائب,,`].join('\n');
    const p = previewImport(sup, csv);
    expect(p.valid).toBe(1);
    expect(p.invalid).toBe(2);
  });
});
