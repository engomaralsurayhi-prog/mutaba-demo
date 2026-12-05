/**
 * Demo data seed. All data is clearly marked as demo (تجريبي) and all dates are relative to
 * "today" so overdue / due-soon signals always look right.
 *
 * Workflows are replayed through the real repositories on a shifted clock, so audit entries,
 * versions and auto-created review transactions are exactly what the application would produce.
 */
import { FACT_CLAUSES, type Role } from '../../shared/domain';
import { loadAuthUser } from '../auth/session';
import { writeAudit } from '../audit/audit';
import { addDays, parseIso, setClock, today as realToday } from '../lib/dates';
import { makeCtx, type Ctx } from '../repositories/common';
import { createDeliverable, deliverableAction } from '../repositories/deliverables';
import { createFact, factAction } from '../repositories/facts';
import { createObservation, observationAction } from '../repositories/observations';
import { addDecision, convertDecision, createTransaction, transactionAction, type TxInput } from '../repositories/transactions';
import { get, run, tx, type DB } from './connection';

/* deterministic PRNG (mulberry32) */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type UserKey = 'leader' | 'supA' | 'supB' | 'exec' | 'appr' | 'admin' | 'supQ';

const USERS: { key: UserKey; name: string; username: string; role: Role; title: string; sites: string[]; types: string[]; unit: UnitKey; units?: UnitKey[] }[] = [
  { key: 'leader', name: 'م. عبدالله بن سعد الحربي', username: 'leader.demo', role: 'leader', title: 'وكيل الهيئة للتشغيل — حساب تجريبي', sites: ['*'], types: ['*'], unit: 'root' },
  { key: 'supA', name: 'م. خالد بن فهد العتيبي', username: 'supervisor.all', role: 'supervisor', title: 'مشرف الطرف الأول — كل المواقع — حساب تجريبي', sites: ['*'], types: ['*'], unit: 'planning' },
  { key: 'supB', name: 'أ. نورة بنت محمد القحطاني', username: 'supervisor.x', role: 'supervisor', title: 'مشرفة الطرف الأول — موقع X فقط — حساب تجريبي', sites: ['X'], types: ['*'], unit: 'planning' },
  { key: 'exec', name: 'أ. فيصل بن ناصر الدوسري', username: 'executor.demo', role: 'executor', title: 'مسؤول إجراء — حساب تجريبي', sites: ['X', 'Y'], types: ['transaction', 'observation'], unit: 'planning' },
  { key: 'appr', name: 'د. سلمان بن عبدالرحمن الشهري', username: 'approver.demo', role: 'approver', title: 'ممثل الطرف الأول المخول بالاعتماد — حساب تجريبي', sites: ['*'], types: ['*'], unit: 'planning' },
  { key: 'admin', name: 'أ. ريم بنت أحمد الزهراني', username: 'admin.demo', role: 'admin', title: 'مدير المنصة — حساب تجريبي', sites: ['*'], types: ['*'], unit: 'root' },
  { key: 'supQ', name: 'أ. هند بنت سالم المطيري', username: 'supervisor.quality', role: 'supervisor', title: 'مشرفة قسم الجودة وخدمات المستفيدين — حساب تجريبي', sites: ['*'], types: ['*'], unit: 'quality', units: ['quality'] },
];

/**
 * Demo organisation chart (names are editable in Admin; site administrations use the placeholder site names).
 * Keys let the seed refer to units; ids are assigned by the database.
 */
type UnitKey = 'root' | 'opsOffice' | 'partnerships' | 'support' | 'contracts' | 'planning' | 'quality' | 'hajj' | 'siteX' | 'siteXom' | 'siteXcrowd' | 'siteY' | 'siteYom' | 'siteYcrowd' | 'siteZ' | 'siteZom' | 'siteZcrowd';
const UNITS: { key: UnitKey; parent: UnitKey | null; name: string; kind: 'general' | 'office' | 'administration' | 'section'; site?: string }[] = [
  { key: 'opsOffice', parent: 'root', name: 'مكتب إدارة التشغيل والصيانة', kind: 'office' },
  { key: 'partnerships', parent: 'root', name: 'مكتب الشراكات والمبادرات', kind: 'office' },
  { key: 'support', parent: 'root', name: 'إدارة الدعم التشغيلي', kind: 'administration' },
  { key: 'contracts', parent: 'support', name: 'قسم العقود', kind: 'section' },
  { key: 'planning', parent: 'support', name: 'قسم التخطيط التشغيلي والدعم الفني', kind: 'section' },
  { key: 'quality', parent: 'support', name: 'قسم الجودة وخدمات المستفيدين', kind: 'section' },
  { key: 'hajj', parent: 'support', name: 'قسم أعمال الحج والعمرة', kind: 'section' },
  { key: 'siteX', parent: 'root', name: 'إدارة موقع X', kind: 'administration', site: 'X' },
  { key: 'siteXom', parent: 'siteX', name: 'قسم التشغيل والصيانة', kind: 'section', site: 'X' },
  { key: 'siteXcrowd', parent: 'siteX', name: 'قسم إدارة الحشود', kind: 'section', site: 'X' },
  { key: 'siteY', parent: 'root', name: 'إدارة موقع Y', kind: 'administration', site: 'Y' },
  { key: 'siteYom', parent: 'siteY', name: 'قسم التشغيل والصيانة', kind: 'section', site: 'Y' },
  { key: 'siteYcrowd', parent: 'siteY', name: 'قسم إدارة الحشود', kind: 'section', site: 'Y' },
  { key: 'siteZ', parent: 'root', name: 'إدارة موقع Z', kind: 'administration', site: 'Z' },
  { key: 'siteZom', parent: 'siteZ', name: 'قسم التشغيل والصيانة', kind: 'section', site: 'Z' },
  { key: 'siteZcrowd', parent: 'siteZ', name: 'قسم إدارة الحشود', kind: 'section', site: 'Z' },
];
/** Filled by seed(): unit key → id. */
const U = {} as Record<UnitKey, number>;

const DEPARTMENTS = ['التشغيل', 'الصيانة', 'الجودة', 'السلامة', 'الحشود', 'تجربة الزائر'];
const D = { ops: 1, maint: 2, quality: 3, safety: 4, crowd: 5, visitor: 6 } as const;

export function seed(db: DB): void {
  const base = realToday();
  const ids = {} as Record<UserKey, number>;

  /** Returns a context for `who` with the clock set to `daysAgo` days before today at `hour`. */
  const at = (who: UserKey, daysAgo: number, hour = 9, minute = 0): Ctx => {
    const d = parseIso(base);
    d.setDate(d.getDate() - daysAgo);
    d.setHours(hour, minute, 0, 0);
    setClock(d);
    return makeCtx(db, loadAuthUser(db, ids[who])!);
  };
  const day = (offset: number) => addDays(base, offset);

  try {
    tx(db, () => {
      /* ── reference data ── */
      run(db, `INSERT INTO sites (id, name, sort) VALUES ('X','موقع X',1), ('Y','موقع Y',2), ('Z','موقع Z',3)`);
      DEPARTMENTS.forEach((n, i) => run(db, 'INSERT INTO departments (id, name) VALUES (?,?)', [i + 1, n]));
      U.root = get<{ id: number }>(db, "SELECT id FROM org_units WHERE code = 'root'")!.id;
      UNITS.forEach((u, i) => {
        U[u.key] = run(db, 'INSERT INTO org_units (parent_id, code, name, kind, site_id, sort) VALUES (?,?,?,?,?,?)', [U[u.parent!], u.key, u.name, u.kind, u.site ?? null, i + 1]).id;
      });
      for (const u of USERS) {
        const { id } = run(
          db,
          `INSERT INTO users (name, username, role, title, active, is_demo, scope_sites, scope_departments, scope_record_types, scope_units, org_unit_id, created_at)
           VALUES (?,?,?,?,1,1,?,?,?,?,?,?)`,
          [u.name, u.username, u.role, u.title, JSON.stringify(u.sites), '["*"]', JSON.stringify(u.types), JSON.stringify(u.units ? u.units.map((k) => String(U[k])) : ['*']), U[u.unit], `${day(-90)} 08:00:00`],
        );
        ids[u.key] = id;
      }

      seedStaffAndAttendance(db, base, ids, at, day);
      seedTransactions(at, day, ids);
      const dl = seedDeliverables(at, day, ids);
      const obs = seedObservations(at, day, ids);
      seedFacts(db, at, day, ids, dl, obs);
    });
  } finally {
    setClock(null);
  }
}

/* ───────────────────────── staff, coverage, attendance ───────────────────────── */

interface PosSpec {
  title: string;
  category: 'manager' | 'engineer' | 'specialist' | 'technician' | 'other';
  site: string | null;
  required: number;
  key?: boolean;
  loaded?: boolean;
  shift?: string;
  /** per slot: 'a' approved employee, 'p' pending substitute (vacancy), 'v' vacancy, 'r' approved with removal requested */
  slots: string;
  vacancySince?: number[];
}

function seedStaffAndAttendance(
  db: DB,
  base: string,
  ids: Record<UserKey, number>,
  at: (who: UserKey, daysAgo: number, hour?: number, minute?: number) => Ctx,
  day: (o: number) => string,
) {
  const positions: PosSpec[] = [
    { title: 'مدير المشروع', category: 'manager', site: null, required: 1, key: true, slots: 'a' },
    { title: 'مهندس إلكترونيات', category: 'engineer', site: null, required: 1, slots: 'a' },
    { title: 'مهندس مدني/معماري', category: 'engineer', site: null, required: 1, slots: 'a' },
    { title: 'مهندس زراعي', category: 'engineer', site: null, required: 1, slots: 'v', vacancySince: [30] },
    { title: 'أخصائي نظم CMMS', category: 'specialist', site: null, required: 1, slots: 'a' },
    { title: 'أخصائي جودة', category: 'specialist', site: null, required: 1, slots: 'a' },
    { title: 'أخصائي تجربة عملاء', category: 'specialist', site: null, required: 1, slots: 'a' },
    { title: 'أخصائي خدمات مساندة', category: 'specialist', site: null, required: 1, slots: 'a' },
    { title: 'محلل بيانات', category: 'other', site: null, required: 1, slots: 'v', vacancySince: [58] },
    { title: 'أخصائي إدارة الوثائق', category: 'other', site: null, required: 1, loaded: true, slots: 'a' },
    { title: 'أخصائي مستودعات', category: 'other', site: null, required: 1, loaded: true, slots: '' },
    { title: 'مهندس عقود ومشتريات', category: 'engineer', site: null, required: 1, loaded: true, slots: 'a' },
    { title: 'مهندس تخطيط وجدولة', category: 'engineer', site: null, required: 1, loaded: true, slots: '' },
    // موقع X
    { title: 'مدير الموقع', category: 'manager', site: 'X', required: 1, key: true, slots: 'a' },
    { title: 'مهندس كهربائي', category: 'engineer', site: 'X', required: 1, key: true, slots: 'a' },
    { title: 'مهندس ميكانيكي', category: 'engineer', site: 'X', required: 1, key: true, slots: 'a' },
    { title: 'أخصائي سلامة', category: 'specialist', site: 'X', required: 1, key: true, slots: 'a' },
    { title: 'أخصائي حشود', category: 'specialist', site: 'X', required: 1, slots: 'a' },
    { title: 'فني كهربائي/ميكانيكي', category: 'technician', site: 'X', required: 3, shift: 'تغطية 3 ورديات 24/7', slots: 'aav', vacancySince: [23] },
    // موقع Y
    { title: 'مدير الموقع', category: 'manager', site: 'Y', required: 1, key: true, slots: 'a' },
    { title: 'مهندس كهربائي', category: 'engineer', site: 'Y', required: 1, key: true, slots: 'p', vacancySince: [41] },
    { title: 'مهندس ميكانيكي', category: 'engineer', site: 'Y', required: 1, key: true, slots: 'a' },
    { title: 'أخصائي سلامة', category: 'specialist', site: 'Y', required: 1, key: true, slots: 'a' },
    { title: 'أخصائي حشود', category: 'specialist', site: 'Y', required: 1, slots: 'r' },
    { title: 'فني كهربائي/ميكانيكي', category: 'technician', site: 'Y', required: 3, shift: 'تغطية 3 ورديات 24/7', slots: 'aaa' },
    // موقع Z
    { title: 'مدير الموقع', category: 'manager', site: 'Z', required: 1, key: true, slots: 'a' },
    { title: 'مهندس كهربائي', category: 'engineer', site: 'Z', required: 1, key: true, slots: 'a' },
    { title: 'مهندس ميكانيكي', category: 'engineer', site: 'Z', required: 1, key: true, slots: 'a' },
    { title: 'أخصائي سلامة', category: 'specialist', site: 'Z', required: 1, key: true, slots: 'v', vacancySince: [12] },
    { title: 'أخصائي حشود', category: 'specialist', site: 'Z', required: 1, slots: 'a' },
    { title: 'فني كهربائي/ميكانيكي', category: 'technician', site: 'Z', required: 3, shift: 'تغطية 3 ورديات 24/7', slots: 'aav', vacancySince: [5] },
  ];

  const names = [
    'أحمد بن علي الغامدي', 'محمد بن صالح المالكي', 'عبدالرحمن بن حسن الشمري', 'ياسر بن عبدالله السبيعي', 'ماجد بن خالد العنزي',
    'سعود بن فهد المطيري', 'تركي بن ناصر القرني', 'بندر بن سعيد الزهراني', 'عمر بن يوسف الحارثي', 'إبراهيم بن محمد البقمي',
    'وليد بن سلطان الرشيدي', 'حمد بن مبارك الدوسري', 'نايف بن عيد الجهني', 'رائد بن سالم العمري', 'مشاري بن فيصل الشهري',
    'هشام بن عادل الأحمدي', 'عادل بن مسفر القحطاني', 'سامي بن حمود البلوي', 'فهد بن راشد الخالدي', 'طلال بن منصور الحربي',
    'زياد بن مرزوق اللحياني', 'أنس بن سعد الثبيتي', 'مازن بن عوض الصاعدي', 'حسام بن جابر الفيفي', 'خالد بن مطلق العصيمي',
    'جمال بن إدريس الهوساوي', 'كريم بن عبدالعزيز التميمي', 'معاذ بن طارق الأنصاري', 'يزيد بن ماجد السلمي', 'لؤي بن هاني البيشي',
  ];
  let nameIdx = 0;
  let code = 1001;
  const employees: { id: number; site: string | null; category: string; positionTitle: string }[] = [];
  const supA = ids.supA;

  for (const p of positions) {
    const { id: posId } = run(
      db,
      // The consultant team belongs to the contract, supervised by the planning section.
      'INSERT INTO positions (title, category, site_id, required_count, count_confirmed, is_key, is_loaded, shift_note, org_unit_id) VALUES (?,?,?,?,0,?,?,?,?)',
      [p.title, p.category, p.site, p.required, p.key ? 1 : 0, p.loaded ? 1 : 0, p.shift ?? null, U.planning],
    );
    let vIdx = 0;
    for (const slot of p.slots) {
      if (slot === 'v' || slot === 'p') {
        const since = day(-(p.vacancySince?.[vIdx++] ?? 10));
        let substitute: number | null = null;
        if (slot === 'p') {
          const { id } = run(
            db,
            `INSERT INTO employees (code, name, position_id, site_id, employer, approval_status, approval_date, active, private_docs_note, created_at)
             VALUES (?,?,?,?, 'second_party', 'pending', NULL, 1, 'السيرة الذاتية وشهادة الهيئة السعودية للمهندسين — تجريبي', ?)`,
            [`E-${code++}`, names[nameIdx++ % names.length]!, posId, p.site, `${day(-8)} 10:00:00`],
          );
          substitute = id;
        }
        run(db, 'INSERT INTO vacancies (position_id, site_id, since_date, substitute_employee_id, note) VALUES (?,?,?,?,?)', [
          posId,
          p.site,
          since,
          substitute,
          slot === 'p' ? 'مرشح بديل بانتظار اعتماد الطرف الأول' : 'لم يقدّم الطرف الثاني مرشحاً بعد',
        ]);
        continue;
      }
      const employer = p.category === 'technician' && nameIdx % 2 === 0 ? 'subcontractor' : 'second_party';
      const { id } = run(
        db,
        `INSERT INTO employees (code, name, position_id, site_id, employer, approval_status, approval_date, active, removal_requested_date, private_docs_note, created_at)
         VALUES (?,?,?,?,?, 'approved', ?, 1, ?, ?, ?)`,
        [
          `E-${code++}`,
          names[nameIdx++ % names.length]!,
          posId,
          p.site,
          employer,
          day(-(80 + (nameIdx % 7))),
          slot === 'r' ? day(-6) : null,
          'الهوية، عقد العمل، الشهادات المهنية — وثائق خاصة (تجريبي)',
          `${day(-90)} 08:00:00`,
        ],
      );
      employees.push({ id, site: p.site, category: p.category, positionTitle: p.title });
    }
  }

  /* 60 days of attendance, imported weekly + some manual entries */
  const rand = rng(20261129);
  const supBId = ids.supB;
  const batches = new Map<number, number>();
  const absences: { attId: number; empId: number; site: string | null; date: string; daysAgo: number }[] = [];
  for (let daysAgo = 59; daysAgo >= 0; daysAgo--) {
    const date = day(-daysAgo);
    const dow = parseIso(date).getDay(); // 5 = Friday, 6 = Saturday
    const week = Math.floor(daysAgo / 7);
    for (const e of employees) {
      const shiftWorker = e.category === 'technician';
      if (!shiftWorker && (dow === 5 || dow === 6)) continue;
      if (shiftWorker && (dow + e.id) % 7 === 0) continue; // rest day rotation
      const r = rand();
      const status = r < 0.035 ? 'absent' : r < 0.1 ? 'late' : r < 0.13 ? 'early_leave' : 'present';
      const manual = daysAgo <= 1 || rand() < 0.08;
      let batchId: number | null = null;
      if (!manual) {
        batchId = batches.get(week) ?? null;
        if (!batchId) {
          const importedAt = `${day(-week * 7)}T05:30:00.000Z`;
          batchId = run(db, 'INSERT INTO import_batches (filename, imported_by, imported_at, row_count, skipped_count) VALUES (?,?,?,0,0)', [
            `حضور-الأسبوع-${String(9 - week).padStart(2, '0')}.csv`,
            supA,
            importedAt,
          ]).id;
          batches.set(week, batchId);
        }
      }
      const shiftStart = shiftWorker ? ['06:00', '14:00', '22:00'][e.id % 3]! : '07:30';
      const [h, m] = shiftStart.split(':').map(Number) as [number, number];
      const lateMin = status === 'late' ? 15 + Math.floor(rand() * 50) : Math.floor(rand() * 8);
      const inTime = `${String((h + Math.floor((m + lateMin) / 60)) % 24).padStart(2, '0')}:${String((m + lateMin) % 60).padStart(2, '0')}`;
      const outH = (h + (status === 'early_leave' ? 5 : 8)) % 24;
      const outTime = `${String(outH).padStart(2, '0')}:${String(Math.floor(rand() * 20)).padStart(2, '0')}`;
      const enteredBy = manual ? (e.site === 'X' ? supBId : supA) : supA;
      const { id: attId } = run(
        db,
        `INSERT INTO attendance (employee_id, date, status, check_in, check_out, source, entered_by, import_batch_id, review_status, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [
          e.id,
          date,
          status,
          status === 'absent' ? null : inTime,
          status === 'absent' || daysAgo === 0 ? null : outTime,
          manual ? 'manual' : 'import',
          enteredBy,
          batchId,
          status === 'absent' ? 'pending' : null,
          `${date}T12:00:00.000Z`,
        ],
      );
      if (status === 'absent') absences.push({ attId, empId: e.id, site: e.site, date, daysAgo });
    }
  }
  for (const [week, id] of batches) {
    const n = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM attendance WHERE import_batch_id = ?', [id])!.n;
    run(db, 'UPDATE import_batches SET row_count = ? WHERE id = ?', [n, id]);
    const ctx = at('supA', week * 7, 8, 30);
    writeAudit(db, ctx.user, { recordType: 'import_batch', recordId: id, ref: `دفعة ${id}`, action: 'import', after: { inserted: n, skipped: 0 }, sites: ['X', 'Y', 'Z'], source: 'import' });
  }

  /* Absence review: older absences reviewed by an authorized user; recent ones stay pending. */
  const just = (empId: number, site: string | null, type: string, from: string, to: string, desc: string, createdDaysAgo: number): number => {
    const ctx = at('supA', createdDaysAgo, 11);
    const { id } = run(
      db,
      `INSERT INTO justifications (employee_id, type, from_date, to_date, description, status, created_by, created_at) VALUES (?,?,?,?,?, 'pending', ?, ?)`,
      [empId, type, from, to, desc, ids.supA, `${day(-createdDaysAgo)}T08:00:00.000Z`],
    );
    writeAudit(db, ctx.user, { recordType: 'justification', recordId: id, action: 'create', after: { type, from_date: from, to_date: to, status: 'pending' }, sites: [site] });
    return id;
  };
  let pendingJustCount = 0;
  absences.forEach((a, i) => {
    if (a.daysAgo <= 6) {
      // Recent: some have a justification awaiting review, the rest await a decision.
      if (pendingJustCount < 3 && i % 2 === 0) {
        just(a.empId, a.site, i % 4 === 0 ? 'leave' : 'excuse', a.date, a.date, 'عذر طبي مرفق من الطرف الثاني — بانتظار المراجعة', Math.max(0, a.daysAgo - 1));
        pendingJustCount++;
      }
      return;
    }
    const reviewer = i % 3 === 0 ? 'appr' : 'supA';
    const ctx = at(reviewer, Math.max(0, a.daysAgo - 2), 13);
    if (i % 4 === 1) {
      run(db, `UPDATE attendance SET review_status = 'unjustified', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?`, [
        ctx.user.id,
        `${day(-(a.daysAgo - 2))}T10:00:00.000Z`,
        'لم يقدّم الطرف الثاني مبرراً خلال المهلة',
        a.attId,
      ]);
      writeAudit(db, ctx.user, { recordType: 'attendance', recordId: a.attId, action: 'review', before: { review_status: 'pending' }, after: { review_status: 'unjustified' }, sites: [a.site] });
    } else {
      const jid = just(a.empId, a.site, i % 3 === 0 ? 'assignment' : 'leave', a.date, a.date, 'مبرر مقدم من الطرف الثاني', a.daysAgo - 1);
      run(db, `UPDATE justifications SET status = 'approved', reviewer_id = ?, reviewed_at = ?, review_note = 'مبرر مقبول' WHERE id = ?`, [
        ctx.user.id,
        `${day(-(a.daysAgo - 2))}T10:00:00.000Z`,
        jid,
      ]);
      run(db, `UPDATE attendance SET review_status = 'justified', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?`, [
        ctx.user.id,
        `${day(-(a.daysAgo - 2))}T10:00:00.000Z`,
        `بناءً على مراجعة المبرر رقم ${jid}`,
        a.attId,
      ]);
      writeAudit(db, ctx.user, { recordType: 'justification', recordId: jid, action: 'review', before: { status: 'pending' }, after: { status: 'approved' }, sites: [a.site] });
    }
  });
}

/* ───────────────────────── transactions & meetings ───────────────────────── */

interface TxSpec {
  ago: number; // received days ago
  due: number | null; // due date offset from today
  type: TxInput['type'];
  site: string;
  dept: number;
  subject: string;
  related?: string;
  owner?: UserKey;
  priority?: TxInput['priority'];
  end: 'new' | 'under_review' | 'assigned' | 'awaiting_reply' | 'completed';
  nextParty?: TxInput['next_party'];
  nextPartyName?: string;
  nextStep?: string;
  outcome?: string;
  /** Owning unit when not the creator's own (the contract's planning section). */
  unit?: UnitKey;
}

function seedTransactions(at: (who: UserKey, daysAgo: number, hour?: number) => Ctx, day: (o: number) => string, ids: Record<UserKey, number>) {
  const specs: TxSpec[] = [
    { ago: 34, due: -12, type: 'incoming', site: 'X', dept: D.maint, subject: 'خطاب الطرف الثاني بشأن تأخر توريد قطع غيار مضخات التكييف', related: 'الطرف الثاني', owner: 'supA', priority: 'high', end: 'awaiting_reply', nextParty: 'second_party', nextPartyName: 'الطرف الثاني — مدير المشروع', nextStep: 'استلام خطة التوريد البديلة' },
    { ago: 28, due: -6, type: 'outgoing', site: 'Y', dept: D.safety, subject: 'إشعار الطرف الثاني بملاحظات السلامة في مخارج الطوارئ', related: 'الطرف الثاني', owner: 'supA', priority: 'urgent', end: 'awaiting_reply', nextParty: 'second_party', nextPartyName: 'الطرف الثاني', nextStep: 'رد الطرف الثاني بخطة المعالجة' },
    { ago: 21, due: -3, type: 'internal', site: 'X', dept: D.ops, subject: 'مراجعة جداول تشغيل الإنارة الخارجية', owner: 'exec', priority: 'medium', end: 'assigned', nextStep: 'إعداد مقترح الجدول المعدل' },
    { ago: 19, due: -1, type: 'task', site: 'Z', dept: D.crowd, unit: 'siteZcrowd', subject: 'تحديث خطة إدارة الحشود لصلاة الجمعة', owner: 'supA', priority: 'high', end: 'under_review', nextStep: 'اعتماد الخطة المحدثة داخلياً' },
    { ago: 16, due: 4, type: 'incoming', site: 'Y', dept: D.quality, subject: 'تقرير الطرف الثاني عن نتائج فحص جودة المياه', related: 'الطرف الثاني', owner: 'appr', priority: 'medium', end: 'awaiting_reply', nextParty: 'first_party', nextPartyName: 'المعتمد', nextStep: 'إبداء الرأي على نتائج الفحص' },
    { ago: 14, due: 6, type: 'task', site: 'X', dept: D.visitor, unit: 'quality', subject: 'رصد ملاحظات الزوار حول دورات المياه', owner: 'exec', priority: 'medium', end: 'assigned', nextStep: 'جمع البيانات الأسبوعية' },
    { ago: 12, due: 2, type: 'outgoing', site: 'Z', dept: D.maint, subject: 'طلب جدول الصيانة الوقائية للمولدات الاحتياطية', related: 'الطرف الثاني', owner: 'supA', priority: 'high', end: 'awaiting_reply', nextParty: 'second_party', nextPartyName: 'الطرف الثاني', nextStep: 'استلام الجدول' },
    { ago: 10, due: 12, type: 'internal', site: 'Y', dept: D.ops, unit: 'siteYom', subject: 'تنسيق مواعيد دخول فرق النظافة مع إدارة الموقع', owner: 'supA', priority: 'low', end: 'assigned', nextStep: 'عقد اجتماع تنسيقي' },
    { ago: 9, due: 9, type: 'incoming', site: 'X', dept: D.safety, subject: 'إفادة الدفاع المدني بموعد زيارة التفتيش الدورية', related: 'المديرية العامة للدفاع المدني', owner: 'supB', priority: 'high', end: 'under_review', nextStep: 'تجهيز ملف السلامة للزيارة' },
    { ago: 8, due: 5, type: 'task', site: 'X', dept: D.maint, subject: 'التحقق من إصلاح تسريب سقف المصلى الشمالي', owner: 'supB', priority: 'urgent', end: 'assigned', nextStep: 'زيارة ميدانية للتحقق' },
    { ago: 6, due: 15, type: 'incoming', site: 'Z', dept: D.visitor, subject: 'مقترح الطرف الثاني لتحسين اللوحات الإرشادية', related: 'الطرف الثاني', end: 'new' },
    { ago: 4, due: 20, type: 'internal', site: 'Y', dept: D.quality, unit: 'quality', subject: 'إعداد قائمة تحقق شهرية لجودة الخدمات', end: 'new' },
    { ago: 3, due: 10, type: 'decision', site: 'X', dept: D.ops, unit: 'siteX', subject: 'قرار بشأن تمديد ساعات تشغيل المواقف في رمضان', owner: 'leader', priority: 'high', end: 'awaiting_reply', nextParty: 'first_party', nextPartyName: 'القيادة', nextStep: 'اتخاذ القرار' },
    { ago: 20, due: -8, type: 'decision', site: 'Y', dept: D.safety, subject: 'قرار بشأن إغلاق المدخل الشرقي مؤقتاً للصيانة', owner: 'appr', priority: 'urgent', end: 'awaiting_reply', nextParty: 'first_party', nextPartyName: 'المعتمد', nextStep: 'اعتماد قرار الإغلاق المؤقت' },
    { ago: 2, due: 7, type: 'outgoing', site: 'X', dept: D.crowd, subject: 'تعميم ضوابط الممرات الآمنة على فريق الطرف الثاني', related: 'الطرف الثاني', owner: 'supB', priority: 'medium', end: 'assigned', nextStep: 'إرسال التعميم' },
    { ago: 1, due: 3, type: 'task', site: 'Y', dept: D.maint, unit: 'siteYom', subject: 'متابعة بلاغ تعطل مصعد ذوي الإعاقة', owner: 'exec', priority: 'urgent', end: 'assigned', nextStep: 'التواصل مع فني الطرف الثاني' },
    { ago: 0, due: 14, type: 'incoming', site: 'Z', dept: D.ops, subject: 'طلب الطرف الثاني اعتماد مورد جديد لمواد التنظيف', related: 'الطرف الثاني', end: 'new' },
    // completed
    { ago: 50, due: -40, type: 'incoming', site: 'X', dept: D.ops, subject: 'خطاب الطرف الثاني بتسمية مدير المشروع', related: 'الطرف الثاني', owner: 'supA', end: 'completed', outcome: 'تم الاطلاع وإحالة السيرة الذاتية للاعتماد' },
    { ago: 45, due: -30, type: 'outgoing', site: 'Y', dept: D.quality, subject: 'طلب نسخة من خطة الجودة', related: 'الطرف الثاني', owner: 'supA', end: 'completed', outcome: 'استُلمت الخطة وأحيلت للمراجعة' },
    { ago: 40, due: -25, type: 'task', site: 'Y', dept: D.safety, subject: 'جولة تفقدية على طفايات الحريق', owner: 'exec', end: 'completed', outcome: 'تم التحقق من صلاحية جميع الطفايات' },
    { ago: 38, due: -20, type: 'internal', site: 'X', dept: D.maint, subject: 'مراجعة عقد صيانة أنظمة الصوت', owner: 'supB', end: 'completed', outcome: 'رُفعت الملاحظات للإدارة القانونية' },
    { ago: 30, due: -15, type: 'incoming', site: 'Y', dept: D.crowd, subject: 'تقرير الطرف الثاني عن كثافة الزوار في المناسبة', related: 'الطرف الثاني', owner: 'supA', end: 'completed', outcome: 'تم الاطلاع وأرشفة التقرير' },
    { ago: 26, due: -10, type: 'task', site: 'Z', dept: D.visitor, unit: 'quality', subject: 'تحليل استبانة رضا الزوار للربع الثالث', owner: 'supA', end: 'completed', outcome: 'أُعد ملخص النتائج' },
    { ago: 22, due: -9, type: 'outgoing', site: 'X', dept: D.safety, subject: 'مخاطبة الطرف الثاني بشأن تدريب فريق الإخلاء', related: 'الطرف الثاني', owner: 'supB', end: 'completed', outcome: 'نُفذ التدريب بحضور 18 موظفاً' },
    { ago: 18, due: -4, type: 'internal', site: 'Y', dept: D.ops, unit: 'siteYom', subject: 'تحديث قائمة جهات الاتصال للطوارئ', owner: 'exec', end: 'completed', outcome: 'تم التحديث والتعميم' },
    { ago: 15, due: -2, type: 'incoming', site: 'Z', dept: D.maint, subject: 'إشعار انتهاء أعمال صيانة النوافير', related: 'الطرف الثاني', owner: 'supA', end: 'completed', outcome: 'تم التحقق ميدانياً' },
    { ago: 11, due: 1, type: 'task', site: 'X', dept: D.quality, subject: 'تدقيق سجلات النظافة اليومية', owner: 'supB', end: 'completed', outcome: 'لا ملاحظات جوهرية' },
    { ago: 7, due: 3, type: 'outgoing', site: 'Y', dept: D.visitor, subject: 'إبلاغ الطرف الثاني بنتائج الزيارة الميدانية', related: 'الطرف الثاني', owner: 'supA', end: 'completed', outcome: 'تم الإرسال واستلام الإفادة' },
    { ago: 24, due: -14, type: 'internal', site: 'Z', dept: D.ops, subject: 'حصر احتياجات المستودع من المستهلكات', owner: 'supA', priority: 'medium', end: 'under_review', nextStep: 'مطابقة الحصر مع سجل المستودع' },
  ];

  for (const s of specs) {
    const ownerId = s.owner ? ids[s.owner] : null;
    const ctx = at(s.site === 'X' && s.owner === 'supB' ? 'supB' : 'supA', s.ago, 9);
    const t = createTransaction(ctx, {
      subject: s.subject,
      type: s.type,
      site_id: s.site,
      department_id: s.dept,
      related_party: s.related ?? null,
      received_date: day(-s.ago),
      due_date: s.due === null ? null : day(s.due),
      priority: s.priority ?? 'medium',
      owner_id: ownerId,
      next_party: s.nextParty ?? 'first_party',
      next_party_name: s.nextPartyName ?? null,
      next_step: s.nextStep ?? (s.owner ? 'المتابعة مع المسؤول' : null),
      org_unit_id: s.unit ? U[s.unit] : null,
    });
    const stepAgo = Math.max(0, s.ago - 1);
    if (s.end === 'under_review') transactionAction(at('supA', stepAgo, 11), t.id, 'status', { status: 'under_review', next_step: s.nextStep });
    if (s.end === 'awaiting_reply') {
      transactionAction(at('supA', stepAgo, 11), t.id, 'reply', {
        body: s.nextParty === 'second_party' ? 'تم إرسال الطلب للطرف الثاني عبر الخطاب الرسمي' : 'رُفعت المعاملة لصاحب الصلاحية',
        status: 'awaiting_reply',
        next_step: s.nextStep,
        next_party: s.nextParty ?? 'first_party',
      });
    }
    if (s.end === 'completed') {
      const closeAgo = Math.max(0, -(s.due ?? 0) + (s.due !== null && s.due < 0 ? -2 : 0));
      transactionAction(at(s.owner ?? 'supA', Math.min(stepAgo, Math.max(0, closeAgo)), 14), t.id, 'close', { outcome: s.outcome ?? 'تمت المعالجة' });
    }
  }

  /* three meetings with decisions converted to tasks */
  const meetings: { ago: number; site: string; subject: string; decisions: { text: string; convert?: { owner: UserKey; due: number } }[] }[] = [
    {
      ago: 25,
      site: 'X',
      subject: 'اجتماع المتابعة الشهري مع الطرف الثاني — موقع X',
      decisions: [
        { text: 'تقديم خطة معالجة ملاحظات التكييف خلال أسبوع', convert: { owner: 'supB', due: -10 } },
        { text: 'تسمية بديل لفني الوردية الليلية', convert: { owner: 'supA', due: 5 } },
        { text: 'مراجعة ترتيب مداخل الزوار في المواسم' },
      ],
    },
    {
      ago: 12,
      site: 'Y',
      subject: 'اجتماع تنسيقي للسلامة والحشود — موقع Y',
      decisions: [
        { text: 'تحديث لوحات الإخلاء في الممرات الجانبية', convert: { owner: 'exec', due: 8 } },
        { text: 'تنفيذ تجربة إخلاء قبل نهاية الشهر', convert: { owner: 'supA', due: 18 } },
      ],
    },
    {
      ago: 3,
      site: 'Z',
      subject: 'اجتماع مراجعة المخرجات التعاقدية',
      decisions: [
        { text: 'استعجال تقديم الجدول الزمني المحدث', convert: { owner: 'supA', due: 4 } },
        { text: 'إعداد ملخص لحالة المخرجات للقيادة' },
      ],
    },
  ];
  for (const m of meetings) {
    const ctx = at('supA', m.ago, 10);
    const mt = createTransaction(ctx, {
      subject: m.subject,
      type: 'meeting',
      site_id: m.site,
      department_id: D.ops,
      related_party: 'الطرف الثاني',
      received_date: day(-m.ago),
      due_date: day(-m.ago + 7),
      owner_id: ids.supA,
      next_step: 'متابعة تنفيذ قرارات الاجتماع',
    });
    for (const d of m.decisions) {
      const decisions = addDecision(at('supA', m.ago, 12), mt.id, d.text);
      const dec = decisions[decisions.length - 1]!;
      if (d.convert) {
        convertDecision(at('supA', m.ago, 13), mt.id, dec.id, { owner_id: ids[d.convert.owner], due_date: day(d.convert.due), next_step: 'تنفيذ قرار الاجتماع' });
      }
    }
    if (m.ago > 20) transactionAction(at('supA', m.ago - 8, 9), mt.id, 'close', { outcome: 'وُزعت القرارات وحُوّلت إلى مهام' });
  }
}

/* ───────────────────────── deliverables ───────────────────────── */

interface DlSeedResult {
  schedule: number;
  lateApproval: number;
  returned: number;
}

function seedDeliverables(at: (who: UserKey, daysAgo: number, hour?: number) => Ctx, day: (o: number) => string, ids: Record<UserKey, number>): DlSeedResult {
  const mk = (ago: number, o: { name: string; type: string; periodicity?: string; clause: string; sites: string[]; due: number | null; source?: string }) =>
    createDeliverable(at('supA', ago, 8), {
      name: o.name,
      type: o.type,
      periodicity: o.periodicity ?? 'once',
      clause_ref: o.clause,
      sites: o.sites,
      submitter_name: 'م. مدير مشروع الطرف الثاني (تجريبي)',
      reviewer_id: ids.supA,
      approver_id: ids.appr,
      approval_due: o.due === null ? null : day(o.due),
      schedule_source: o.source ?? 'البرنامج الزمني المعتمد — بانتظار التأكيد',
    }).id;

  const act = (who: UserKey, ago: number, id: number, action: string, body: Record<string, unknown> = {}) => deliverableAction(at(who, ago, 10), id, action, body);

  const ALL = ['X', 'Y', 'Z'];
  // "الجدول الزمني" — not submitted, submission due passed (overdue).
  const schedule = mk(60, { name: 'الجدول الزمني', type: 'schedule', clause: 'تقديم جدول زمني للاعتماد خلال 30 يوماً من استلام الموقع', sites: ALL, due: -2, source: 'مهلة 30 يوماً من تاريخ استلام الموقع (التاريخ للحسم)' });

  // not due yet
  mk(30, { name: 'خطة إدارة الجودة', type: 'plan', clause: 'تقديم خطة الجودة وفق نظام الجودة المعتمد', sites: ALL, due: 75 });
  mk(30, { name: 'دليل إجراءات التشغيل القياسية', type: 'procedure', clause: 'إعداد أدلة التشغيل والصيانة', sites: ALL, due: 110 });
  mk(30, { name: 'تقرير الأداء الربعي — الربع الأول', type: 'report', periodicity: 'quarterly', clause: 'تقديم تقارير الأداء الدورية', sites: ALL, due: 95 });
  mk(30, { name: 'خطة الاستجابة للطوارئ', type: 'plan', clause: 'إعداد خطط الطوارئ والإخلاء', sites: ['Y'], due: null, source: 'غير محدد في البرنامج الزمني' });

  // due (submission within 7 days)
  mk(40, { name: 'التقرير الشهري — موقع X', type: 'report', periodicity: 'monthly', clause: 'تقديم تقرير شهري عن أعمال الإشراف', sites: ['X'], due: 17 });
  mk(40, { name: 'التقرير الشهري — موقع Y', type: 'report', periodicity: 'monthly', clause: 'تقديم تقرير شهري عن أعمال الإشراف', sites: ['Y'], due: 19 });
  mk(40, { name: 'خطة الصيانة الوقائية السنوية', type: 'plan', clause: 'إعداد خطة صيانة وقائية معتمدة', sites: ALL, due: 15 });

  // overdue for approval, still under review
  const lateApproval = mk(70, { name: 'دراسة تقييم حالة الأصول', type: 'study', clause: 'إعداد دراسة حصر وتقييم الأصول', sites: ['X', 'Z'], due: -5 });
  act('supA', 30, lateApproval, 'receive', { note: 'استُلمت الدراسة ورقياً وإلكترونياً' });
  act('supA', 27, lateApproval, 'start_review');

  // another pending overdue submission
  mk(50, { name: 'التقرير الشهري — موقع Z', type: 'report', periodicity: 'monthly', clause: 'تقديم تقرير شهري عن أعمال الإشراف', sites: ['Z'], due: 9 });

  // received (awaiting review)
  const r1 = mk(45, { name: 'خطة إدارة الحشود الموسمية', type: 'plan', clause: 'إعداد خطة إدارة الحشود', sites: ['Y', 'Z'], due: 20 });
  act('supA', 2, r1, 'receive');
  const r2 = mk(45, { name: 'تقرير قياس رضا الزوار', type: 'report', periodicity: 'quarterly', clause: 'قياس تجربة الزائر دورياً', sites: ALL, due: 12 });
  act('supA', 1, r2, 'receive');

  // under review
  const u1 = mk(50, { name: 'خطة السلامة والصحة المهنية', type: 'plan', clause: 'تقديم خطة السلامة المعتمدة', sites: ALL, due: 10 });
  act('supA', 9, u1, 'receive');
  act('supA', 7, u1, 'start_review');

  // returned for completion (awaiting resubmission)
  const returned = mk(55, { name: 'تقرير حصر الأصول الكهربائية', type: 'report', clause: 'حصر الأصول وتسجيلها في نظام CMMS', sites: ['X'], due: 6 });
  act('supA', 20, returned, 'receive');
  act('supA', 18, returned, 'start_review');
  act('supA', 15, returned, 'return', { review_notes: 'التقرير لا يشمل لوحات التوزيع الفرعية في السطح، ويلزم إرفاق صور الترقيم.' });
  act('supA', 13, returned, 'reply', { reply: 'سيتم استكمال الحصر وإعادة التقديم خلال أسبوعين' });

  const ret2 = mk(55, { name: 'خطة التدريب والتأهيل', type: 'plan', clause: 'تأهيل الكوادر وفق خطة تدريب معتمدة', sites: ALL, due: 25 });
  act('supA', 12, ret2, 'receive');
  act('supA', 10, ret2, 'return', { review_notes: 'تفتقد الخطة إلى جدول زمني للدورات ومؤشرات قياس الأثر.' });

  // v1 returned → v2 resubmitted and under review (version history)
  const v2 = mk(60, { name: 'دليل التشغيل والصيانة لأنظمة التكييف', type: 'procedure', clause: 'إعداد أدلة التشغيل والصيانة', sites: ['X', 'Y'], due: 8 });
  act('supA', 26, v2, 'receive');
  act('supA', 24, v2, 'start_review');
  act('supA', 21, v2, 'return', { review_notes: 'يلزم إضافة جداول الفحص الدوري وأرقام قطع الغيار المعتمدة.' });
  act('supA', 19, v2, 'reply', { reply: 'تمت إضافة الجداول المطلوبة في الإصدار الثاني' });
  act('supA', 6, v2, 'receive', { note: 'إعادة تقديم بعد الاستكمال' });
  act('supA', 4, v2, 'start_review');

  // awaiting approval
  const a1 = mk(50, { name: 'خطة النظافة والتعقيم', type: 'plan', clause: 'إعداد خطة النظافة', sites: ALL, due: 3 });
  act('supA', 11, a1, 'receive');
  act('supA', 9, a1, 'start_review');
  act('supA', 4, a1, 'forward', { review_notes: 'الخطة مستوفية بعد المراجعة الفنية' });
  const a2 = mk(50, { name: 'تقرير الأداء الشهري — أكتوبر', type: 'report', periodicity: 'monthly', clause: 'تقديم تقارير الأداء الدورية', sites: ALL, due: 1 });
  act('supA', 14, a2, 'receive');
  act('supA', 12, a2, 'start_review');
  act('appr', 8, a2, 'return', { review_notes: 'مؤشرات الحضور غير مطابقة لسجلات البصمة.' });
  act('supA', 5, a2, 'receive');
  act('supA', 3, a2, 'forward', { review_notes: 'تمت المطابقة' });

  // approved
  const ap = (name: string, type: string, due: number, recvAgo: number, apprAgo: number, sites: string[]) => {
    const id = mk(recvAgo + 20, { name, type, clause: 'مخرجات الإشراف المعتمدة', sites, due });
    act('supA', recvAgo, id, 'receive');
    act('supA', recvAgo - 2, id, 'start_review');
    act('supA', recvAgo - 4, id, 'forward', { review_notes: 'مستوفٍ' });
    act('appr', apprAgo, id, 'approve', { decision: 'اعتماد المخرج دون ملاحظات' });
    return id;
  };
  ap('خطة التعبئة والتجهيز', 'plan', -40, 60, 45, ALL);
  ap('الهيكل التنظيمي لفريق الطرف الثاني', 'plan', -35, 50, 38, ALL);
  ap('التقرير الشهري — سبتمبر', 'report', -20, 30, 22, ALL);
  ap('تقرير الأداء الشهري — موقع Y', 'report', -14, 28, 10, ['Y']); // approved after due → late

  return { schedule, lateApproval, returned };
}

/* ───────────────────────── observations ───────────────────────── */

function seedObservations(at: (who: UserKey, daysAgo: number, hour?: number) => Ctx, day: (o: number) => string, ids: Record<UserKey, number>) {
  type Step = 'assign' | 'reply' | 'submit' | 'pass' | 'fail' | 'reopen';
  const specs: { ago: number; due: number; type: string; site: string; loc: string; sev: string; desc: string; by: UserKey; steps: Step[] }[] = [
    { ago: 2, due: 5, type: 'cleanliness', site: 'X', loc: 'دورات مياه الرجال — البوابة 3', sev: 'medium', desc: 'تراكم مخلفات وعدم انتظام جدول التنظيف', by: 'supB', steps: [] },
    { ago: 1, due: 6, type: 'maintenance', site: 'Y', loc: 'المصلى الرئيسي — الصف الخامس', sev: 'high', desc: 'تعطل وحدة تكييف مركزية في الجهة الغربية', by: 'supA', steps: [] },
    { ago: 0, due: 3, type: 'safety', site: 'Y', loc: 'مخرج الطوارئ الشرقي', sev: 'critical', desc: 'عوائق أمام مخرج الطوارئ', by: 'exec', steps: [] },
    { ago: 15, due: -4, type: 'discipline', site: 'Y', loc: 'البوابة الرئيسية', sev: 'medium', desc: 'عدم ارتداء البطاقة التعريفية من قبل موظفي الطرف الثاني', by: 'supA', steps: ['assign'] },
    { ago: 9, due: 2, type: 'crowd', site: 'X', loc: 'الساحة الخارجية', sev: 'high', desc: 'ضعف تنظيم مسارات الدخول وقت الذروة', by: 'supB', steps: ['assign'] },
    { ago: 7, due: 7, type: 'visitor_experience', site: 'X', loc: 'مكتب الإرشاد', sev: 'low', desc: 'عدم توفر مطبوعات إرشادية بلغات متعددة', by: 'exec', steps: ['assign'] },
    { ago: 18, due: -6, type: 'maintenance', site: 'X', loc: 'غرفة المضخات', sev: 'high', desc: 'تسريب في خط المياه الرئيسي', by: 'supA', steps: ['assign'] },
    { ago: 12, due: 1, type: 'quality', site: 'Y', loc: 'مستودع المستهلكات', sev: 'medium', desc: 'عدم مطابقة سجل الاستلام للكميات الفعلية', by: 'supA', steps: ['assign', 'reply'] },
    { ago: 10, due: 4, type: 'cleanliness', site: 'Z', loc: 'الممر الشمالي', sev: 'low', desc: 'بقع على الأرضيات الرخامية', by: 'supA', steps: ['assign', 'reply'] },
    { ago: 20, due: -9, type: 'safety', site: 'X', loc: 'السطح', sev: 'high', desc: 'غياب حواجز الحماية حول فتحات التهوية', by: 'supB', steps: ['assign', 'reply'] },
    { ago: 14, due: 0, type: 'maintenance', site: 'Y', loc: 'دورات مياه النساء', sev: 'medium', desc: 'تعطل صنابير الوضوء الآلية', by: 'exec', steps: ['assign', 'reply', 'submit'] },
    { ago: 16, due: -2, type: 'crowd', site: 'Z', loc: 'البوابة 1', sev: 'medium', desc: 'نقص في عدد المنظمين وقت صلاة الجمعة', by: 'supA', steps: ['assign', 'reply', 'submit'] },
    { ago: 11, due: 3, type: 'visitor_experience', site: 'X', loc: 'مواقف السيارات', sev: 'low', desc: 'لوحات إرشادية باهتة', by: 'supB', steps: ['assign', 'reply', 'submit'] },
    { ago: 40, due: -30, type: 'safety', site: 'Y', loc: 'غرفة الكهرباء', sev: 'critical', desc: 'أبواب غرف الكهرباء غير مقفلة', by: 'supA', steps: ['assign', 'reply', 'submit', 'pass'] },
    { ago: 35, due: -25, type: 'cleanliness', site: 'X', loc: 'الساحات', sev: 'medium', desc: 'تأخر تفريغ حاويات النفايات', by: 'supB', steps: ['assign', 'reply', 'submit', 'pass'] },
    { ago: 30, due: -18, type: 'maintenance', site: 'Z', loc: 'المئذنة', sev: 'high', desc: 'خلل في إنارة المئذنة', by: 'supA', steps: ['assign', 'reply', 'submit', 'pass'] },
    { ago: 25, due: -12, type: 'quality', site: 'X', loc: 'المكتبة', sev: 'low', desc: 'عدم تحديث سجل الجرد', by: 'exec', steps: ['assign', 'reply', 'submit', 'pass'] },
    { ago: 28, due: -8, type: 'discipline', site: 'Z', loc: 'البوابة 2', sev: 'medium', desc: 'عدم ارتداء الزي الموحد', by: 'supA', steps: ['assign', 'reply', 'submit', 'fail'] },
    { ago: 33, due: -5, type: 'maintenance', site: 'Y', loc: 'نظام الصوت', sev: 'high', desc: 'صدى في مكبرات الصوت بالمصلى', by: 'supA', steps: ['assign', 'reply', 'submit', 'pass', 'reopen'] },
    { ago: 22, due: -1, type: 'safety', site: 'X', loc: 'مستودع المواد الكيميائية', sev: 'critical', desc: 'تخزين مواد التنظيف دون بطاقات سلامة', by: 'supB', steps: ['assign', 'reply', 'submit', 'fail'] },
  ];
  const created: number[] = [];
  for (const s of specs) {
    const ctx = at(s.by, s.ago, 10);
    const o = createObservation(ctx, {
      type: s.type,
      site_id: s.site,
      location_detail: s.loc,
      severity: s.sev,
      description: s.desc,
      responsible_party: 'الطرف الثاني — مدير الموقع',
      due_date: day(s.due),
      follow_up_user_id: s.by === 'exec' ? ids.exec : s.site === 'X' ? ids.supB : ids.supA,
      corrective_action: null,
    });
    created.push(o.id);
    const sup: UserKey = s.site === 'X' ? 'supB' : 'supA';
    let ago = s.ago;
    const next = () => (ago = Math.max(0, ago - 2));
    for (const step of s.steps) {
      switch (step) {
        case 'assign':
          observationAction(at(sup, next(), 11), o.id, 'assign', { corrective_action: 'معالجة الملاحظة وإرفاق ما يثبت الإصلاح' });
          break;
        case 'reply':
          observationAction(at(sup, next(), 12), o.id, 'reply', { reply: 'أفاد الطرف الثاني بمعالجة الملاحظة وإرفاق الصور' });
          break;
        case 'submit':
          observationAction(at(sup, next(), 13), o.id, 'submit_verification', {});
          break;
        case 'pass':
          observationAction(at(sup, next(), 14), o.id, 'verify', { passed: true, result: 'تم التحقق ميدانياً من المعالجة' });
          break;
        case 'fail':
          observationAction(at(sup, next(), 14), o.id, 'verify', { passed: false, result: 'المعالجة غير مكتملة عند التحقق الميداني' });
          break;
        case 'reopen':
          observationAction(at(sup, next(), 15), o.id, 'reopen', { reason: 'عاودت المشكلة الظهور بعد الإغلاق' });
          break;
      }
    }
  }
  return { discipline: created[3]!, all: created };
}

/* ───────────────────────── contractual facts (no amounts) ───────────────────────── */

function seedFacts(
  db: DB,
  at: (who: UserKey, daysAgo: number, hour?: number) => Ctx,
  day: (o: number) => string,
  ids: Record<UserKey, number>,
  dl: DlSeedResult,
  obs: { discipline: number },
) {
  const yVacancy = get<{ id: number }>(db, `SELECT v.id FROM vacancies v JOIN positions p ON p.id = v.position_id WHERE v.site_id = 'Y' AND p.title = 'مهندس كهربائي'`);
  const f1 = createFact(at('supA', 1, 9), {
    clause: FACT_CLAUSES[0],
    description: 'لم يقدّم الطرف الثاني مخرج «الجدول الزمني» حتى تجاوز موعد التقديم.',
    start_date: day(-16),
    sites: ['X', 'Y', 'Z'],
    evidence: [{ record_type: 'deliverable', record_id: dl.schedule, note: 'سجل المخرج وحالته' }],
  });
  factAction(at('supA', 0, 9), f1.id, 'assess', {});

  const f2 = createFact(at('supA', 3, 9), {
    clause: FACT_CLAUSES[1],
    description: 'تجاوز مخرج «دراسة تقييم حالة الأصول» موعد الاعتماد دون مبرر معتمد.',
    start_date: day(-5),
    sites: ['X', 'Z'],
    evidence: [{ record_type: 'deliverable', record_id: dl.lateApproval }],
  });
  factAction(at('supA', 2, 10), f2.id, 'present', { reviewer_id: ids.appr });

  createFact(at('supA', 14, 9), {
    clause: FACT_CLAUSES[3],
    description: 'أعيد «تقرير حصر الأصول الكهربائية» للاستكمال لعدم شموله لوحات التوزيع الفرعية.',
    start_date: day(-15),
    end_date: null,
    sites: ['X'],
    evidence: [{ record_type: 'deliverable', record_id: dl.returned }],
  });

  const f4 = createFact(at('supA', 44, 9), {
    clause: FACT_CLAUSES[4],
    description: 'تعذّر دخول ممثل الهيئة إلى نظام البصمة السحابي للطرف الثاني (واقعة مسجلة يدوياً).',
    start_date: day(-45),
    end_date: day(-38),
    sites: ['X', 'Y', 'Z'],
    evidence: [],
  });
  factAction(at('supA', 37, 9), f4.id, 'present', { reviewer_id: ids.appr });
  factAction(at('appr', 35, 11), f4.id, 'decide', { decision_note: 'تم الاطلاع، ومُكّن ممثل الهيئة من الدخول؛ تحفظ الواقعة للتوثيق.' });

  createFact(at('supA', 12, 9), {
    clause: FACT_CLAUSES[5],
    description: 'رُصد عدم ارتداء البطاقة التعريفية في البوابة الرئيسية (ملاحظة انضباط).',
    start_date: day(-15),
    sites: ['Y'],
    evidence: [{ record_type: 'observation', record_id: obs.discipline }],
  });

  if (yVacancy) {
    const f6 = createFact(at('supA', 30, 9), {
      clause: FACT_CLAUSES[7],
      description: 'وظيفة «مهندس كهربائي» في موقع Y شاغرة، والمرشح البديل بانتظار الاعتماد.',
      start_date: day(-41),
      sites: ['Y'],
      evidence: [{ record_type: 'vacancy', record_id: yVacancy.id }],
    });
    factAction(at('supA', 20, 9), f6.id, 'present', { reviewer_id: ids.appr });
  }

  createFact(at('supA', 2, 9), {
    clause: FACT_CLAUSES[2],
    description: 'أكثر من مخرج متأخر خلال الفترة الحالية.',
    start_date: day(-5),
    sites: ['X', 'Y', 'Z'],
    repetition_note: 'معيار التكرار يحتاج إلى حسم',
    evidence: [
      { record_type: 'deliverable', record_id: dl.schedule },
      { record_type: 'deliverable', record_id: dl.lateApproval },
    ],
  });
}
