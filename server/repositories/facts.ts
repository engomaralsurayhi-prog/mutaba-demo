import { FACT_STATUSES, type FactStatus } from '../../shared/domain';
import { can } from '../auth/session';
import { diff, writeAudit } from '../audit/audit';
import { all, get, run, scalar, tx } from '../db/connection';
import { isValidIsoDate, nowIso } from '../lib/dates';
import { badRequest, forbidden, notFound } from '../lib/http';
import { Where } from '../scope/scope';
import { attachmentsFor, likeParam, limitClause, lit, nextRef, resolveOrgUnit, timelineFor, type Ctx, type ListQuery } from './common';

/**
 * Contractual facts log — documentation and display only.
 * There is no amount/penalty field and nothing here calculates one.
 */
export interface FactRow {
  id: number;
  ref: string;
  clause: string;
  description: string;
  start_date: string;
  end_date: string | null;
  duration_days: number;
  ongoing: number;
  status: FactStatus;
  repetition_note: string | null;
  reviewer_id: number | null;
  reviewer_name: string | null;
  decision_note: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  created_by: number;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  site_ids: string;
  site_names: string;
  evidence_count: number;
  org_unit_id: number;
  org_unit_name: string | null;
}

function selectSql(today: string): string {
  const T = lit(today);
  return `SELECT f.*, ru.name AS reviewer_name, du.name AS decided_by_name, cu.name AS created_by_name,
    (SELECT ou.name FROM org_units ou WHERE ou.id = f.org_unit_id) AS org_unit_name,
    CAST(julianday(COALESCE(f.end_date, ${T})) - julianday(f.start_date) AS INTEGER) + 1 AS duration_days,
    CASE WHEN f.end_date IS NULL THEN 1 ELSE 0 END AS ongoing,
    (SELECT group_concat(site_id, ',') FROM (SELECT fs.site_id FROM fact_sites fs WHERE fs.fact_id = f.id ORDER BY fs.site_id)) AS site_ids,
    (SELECT group_concat(name, '، ') FROM (SELECT s.name FROM fact_sites fs JOIN sites s ON s.id = fs.site_id WHERE fs.fact_id = f.id ORDER BY s.sort)) AS site_names,
    (SELECT COUNT(*) FROM fact_evidence e WHERE e.fact_id = f.id) AS evidence_count
  FROM facts f LEFT JOIN users ru ON ru.id = f.reviewer_id LEFT JOIN users du ON du.id = f.decided_by JOIN users cu ON cu.id = f.created_by`;
}

function scopeWhere(ctx: Ctx, requestedSite?: string, requestedUnit?: string): Where {
  ctx.scope.assertType('fact');
  if (!can(ctx.user, 'facts.view')) throw forbidden('سجل الوقائع متاح للقيادات والمشرفين والمعتمدين فقط');
  const w = new Where();
  ctx.scope.applyMultiSite(w, 'fact_sites', 'fact_id', 'f.id', requestedSite);
  ctx.scope.applyUnit(w, 'f.org_unit_id', requestedUnit);
  return w;
}

export function factKpiPredicate(kpi: string): string | null {
  switch (kpi) {
    case 'presented':
      return `f.status = 'presented'`;
    case 'open':
      return `f.status IN ('observed','under_assessment','presented')`;
    default:
      return null;
  }
}

export function factWhere(ctx: Ctx, lq: ListQuery): Where {
  const w = scopeWhere(ctx, lq.site, lq.unit);
  if (lq.range) w.add('f.start_date <= ? AND (f.end_date IS NULL OR f.end_date >= ?)', lq.range.end, lq.range.start);
  const st = lq.status ?? lq.tab;
  if (st && st !== 'all' && (FACT_STATUSES as readonly string[]).includes(st)) w.add('f.status = ?', st);
  if (lq.raw.clause) w.add('f.clause = ?', lq.raw.clause);
  if (lq.q) w.add(`(f.description LIKE ? ESCAPE '\\' OR f.ref LIKE ? ESCAPE '\\' OR f.clause LIKE ? ESCAPE '\\')`, likeParam(lq.q), likeParam(lq.q), likeParam(lq.q));
  if (lq.kpi) {
    const p = factKpiPredicate(lq.kpi);
    if (p) w.add(p);
  }
  return w;
}

export function listFacts(ctx: Ctx, lq: ListQuery): { total: number; rows: FactRow[] } {
  const w = factWhere(ctx, lq);
  const total = scalar(ctx.db, `SELECT COUNT(*) FROM facts f ${w.sql()}`, w.params);
  const sorts: Record<string, string> = { ref: 'f.ref', start_date: 'f.start_date', end_date: 'f.end_date', status: 'f.status', updated_at: 'f.updated_at' };
  const sortCol = lq.sort && Object.hasOwn(sorts, lq.sort) ? sorts[lq.sort] : undefined;
  const order = sortCol ? `${sortCol} ${lq.dir === 'desc' ? 'DESC' : 'ASC'}, f.id DESC` : `f.start_date DESC, f.id DESC`;
  const rows = all<FactRow>(ctx.db, `${selectSql(ctx.today)} ${w.sql()} ORDER BY ${order}${limitClause(lq)}`, w.params).map(fix);
  return { total, rows };
}

export function countFacts(ctx: Ctx, lq: ListQuery): number {
  if (!ctx.scope.canType('fact') || !can(ctx.user, 'facts.view')) return 0;
  const w = factWhere(ctx, lq);
  return scalar(ctx.db, `SELECT COUNT(*) FROM facts f ${w.sql()}`, w.params);
}

function fix(r: FactRow): FactRow {
  r.site_ids = r.site_ids ?? '';
  r.site_names = r.site_names ?? '';
  return r;
}

export function getFact(ctx: Ctx, id: number): FactRow {
  const w = scopeWhere(ctx);
  w.add('f.id = ?', id);
  const row = get<FactRow>(ctx.db, `${selectSql(ctx.today)} ${w.sql()}`, w.params);
  if (!row) throw notFound();
  return fix(row);
}

export interface EvidenceItem {
  id: number;
  record_type: string;
  record_id: number;
  note: string | null;
  ref: string | null;
  title: string | null;
  status: string | null;
  accessible: boolean;
}

/** Resolves evidence links, hiding details of records outside the viewer's scope. */
function resolveEvidence(ctx: Ctx, factId: number): EvidenceItem[] {
  const links = all<{ id: number; record_type: string; record_id: number; note: string | null }>(ctx.db, 'SELECT * FROM fact_evidence WHERE fact_id = ? ORDER BY id', [factId]);
  return links.map((l) => {
    let info: { ref: string; title: string; status: string; sites: string[] } | undefined;
    if (l.record_type === 'deliverable') {
      const d = get<{ ref: string; name: string; status: string; sites: string | null }>(
        ctx.db,
        `SELECT ref, name, status, (SELECT group_concat(site_id) FROM deliverable_sites WHERE deliverable_id = d.id) AS sites FROM deliverables d WHERE id = ?`,
        [l.record_id],
      );
      if (d) info = { ref: d.ref, title: d.name, status: d.status, sites: (d.sites ?? '').split(',').filter(Boolean) };
    } else if (l.record_type === 'observation') {
      const o = get<{ ref: string; description: string; status: string; site_id: string }>(ctx.db, 'SELECT ref, description, status, site_id FROM observations WHERE id = ?', [l.record_id]);
      if (o) info = { ref: o.ref, title: o.description, status: o.status, sites: [o.site_id] };
    } else if (l.record_type === 'transaction') {
      const t = get<{ ref: string; subject: string; status: string; site_id: string }>(ctx.db, 'SELECT ref, subject, status, site_id FROM transactions WHERE id = ?', [l.record_id]);
      if (t) info = { ref: t.ref, title: t.subject, status: t.status, sites: [t.site_id] };
    } else if (l.record_type === 'vacancy') {
      const v = get<{ title: string; since_date: string; site_id: string | null; filled_date: string | null }>(
        ctx.db,
        'SELECT p.title, v.since_date, v.site_id, v.filled_date FROM vacancies v JOIN positions p ON p.id = v.position_id WHERE v.id = ?',
        [l.record_id],
      );
      if (v) info = { ref: `شغور #${l.record_id}`, title: `${v.title} — شاغرة منذ ${v.since_date}`, status: v.filled_date ? 'filled' : 'open', sites: v.site_id ? [v.site_id] : [] };
    } else if (l.record_type === 'attendance') {
      const a = get<{ name: string; date: string; status: string; site_id: string | null }>(
        ctx.db,
        'SELECT e.name, a.date, a.status, e.site_id FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.id = ?',
        [l.record_id],
      );
      if (a) info = { ref: `حضور #${l.record_id}`, title: `${a.name} — ${a.date}`, status: a.status, sites: a.site_id ? [a.site_id] : [] };
    }
    const typeKey = l.record_type === 'vacancy' ? 'attendance' : l.record_type;
    const accessible =
      !!info &&
      ctx.scope.canType(typeKey as 'deliverable') &&
      (ctx.scope.allSites || info.sites.some((s) => ctx.scope.allowsSite(s)));
    return {
      id: l.id,
      record_type: l.record_type,
      record_id: l.record_id,
      note: l.note,
      ref: accessible ? info!.ref : null,
      title: accessible ? info!.title : null,
      status: accessible ? info!.status : null,
      accessible,
    };
  });
}

export function factPermissions(ctx: Ctx, r: FactRow) {
  const manage = can(ctx.user, 'facts.manage');
  const authority = ctx.user.role === 'approver' || ctx.user.role === 'leader';
  return {
    edit: manage && r.status !== 'archived',
    assess: manage && r.status === 'observed',
    present: manage && (r.status === 'observed' || r.status === 'under_assessment'),
    decide: authority && r.status === 'presented',
    archive: manage && r.status !== 'archived' && r.status !== 'presented',
  };
}

export function factDetail(ctx: Ctx, id: number) {
  const record = getFact(ctx, id);
  return {
    record,
    evidence: resolveEvidence(ctx, id),
    attachments: attachmentsFor(ctx.db, 'fact', [id]),
    timeline: timelineFor(ctx.db, [{ type: 'fact', ids: [id] }]),
    permissions: factPermissions(ctx, record),
    note: 'السجل للتوثيق والعرض؛ لا يحتسب غرامات ولا يصدر قرارات',
  };
}

function snapshot(r: FactRow): Record<string, unknown> {
  return {
    clause: r.clause,
    org_unit_id: r.org_unit_id,
    description: r.description,
    start_date: r.start_date,
    end_date: r.end_date,
    status: r.status,
    repetition_note: r.repetition_note,
    reviewer_id: r.reviewer_id,
    decision_note: r.decision_note,
    sites: r.site_ids,
  };
}

function patch(ctx: Ctx, before: FactRow, changes: Record<string, string | number | null>, action: string): FactRow {
  const keys = Object.keys(changes);
  run(ctx.db, `UPDATE facts SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...keys.map((k) => changes[k] ?? null), nowIso(), before.id]);
  const after = getFact(ctx, before.id);
  const d = diff(snapshot(before), snapshot(after));
  writeAudit(ctx.db, ctx.user, { recordType: 'fact', recordId: before.id, ref: before.ref, action, before: d?.before, after: d?.after, sites: after.site_ids.split(',') });
  return after;
}

const EVIDENCE_TYPES = ['deliverable', 'observation', 'transaction', 'attendance', 'vacancy'];

export function createFact(ctx: Ctx, body: Record<string, unknown>): FactRow {
  scopeWhere(ctx);
  if (!can(ctx.user, 'facts.manage')) throw forbidden();
  const clause = typeof body.clause === 'string' ? body.clause.trim() : '';
  if (!clause) throw badRequest('الحقل «البند المرتبط» مطلوب', { field: 'clause' });
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (!description) throw badRequest('الحقل «الوصف» مطلوب', { field: 'description' });
  const start = String(body.start_date ?? '');
  if (!isValidIsoDate(start)) throw badRequest('الحقل «تاريخ البدء» مطلوب', { field: 'start_date' });
  const end = body.end_date ? String(body.end_date) : null;
  if (end && (!isValidIsoDate(end) || end < start)) throw badRequest('تاريخ الانتهاء غير صالح', { field: 'end_date' });
  const sites = Array.isArray(body.sites) ? body.sites.map(String) : [];
  if (!sites.length) throw badRequest('يلزم اختيار موقع واحد على الأقل', { field: 'sites' });
  for (const s of sites) if (!ctx.scope.allowsSite(s)) throw forbidden('الموقع خارج نطاق صلاحيتك');
  const unitId = resolveOrgUnit(ctx, body.org_unit_id);
  const evidence = Array.isArray(body.evidence) ? (body.evidence as { record_type?: unknown; record_id?: unknown; note?: unknown }[]) : [];
  return tx(ctx.db, () => {
    const ref = nextRef(ctx.db, 'facts', 'CF', ctx.today.slice(0, 4));
    const now = nowIso();
    const { id } = run(
      ctx.db,
      `INSERT INTO facts (ref, clause, description, start_date, end_date, status, repetition_note, reviewer_id, created_by, created_at, updated_at, org_unit_id)
       VALUES (?,?,?,?,?, 'observed', ?,?,?,?,?,?)`,
      [ref, clause, description, start, end, typeof body.repetition_note === 'string' ? body.repetition_note : null, body.reviewer_id ? Number(body.reviewer_id) : null, ctx.user.id, now, now, unitId],
    );
    for (const s of sites) run(ctx.db, 'INSERT INTO fact_sites (fact_id, site_id) VALUES (?,?)', [id, s]);
    for (const e of evidence) {
      const rt = String(e.record_type ?? '');
      const rid = Number(e.record_id);
      if (!EVIDENCE_TYPES.includes(rt) || !Number.isInteger(rid)) throw badRequest('رابط دليل غير صالح', { field: 'evidence' });
      run(ctx.db, 'INSERT INTO fact_evidence (fact_id, record_type, record_id, note) VALUES (?,?,?,?)', [id, rt, rid, typeof e.note === 'string' ? e.note : null]);
    }
    const row = getFact(ctx, id);
    writeAudit(ctx.db, ctx.user, { recordType: 'fact', recordId: id, ref, action: 'create', after: { ...snapshot(row), evidence: evidence.length }, sites });
    return row;
  });
}

export function factAction(ctx: Ctx, id: number, action: string, body: Record<string, unknown>): FactRow {
  const r = getFact(ctx, id);
  const p = factPermissions(ctx, r);
  const text = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '');
  return tx(ctx.db, () => {
    switch (action) {
      case 'assess':
        if (!p.assess) throw forbidden();
        return patch(ctx, r, { status: 'under_assessment' }, 'status_change');
      case 'present':
        // Routes evidence to the authorized representative; does not determine an outcome.
        if (!p.present) throw forbidden();
        return patch(ctx, r, { status: 'presented', reviewer_id: body.reviewer_id ? Number(body.reviewer_id) : r.reviewer_id }, 'present');
      case 'decide': {
        if (!p.decide) throw forbidden('تسجيل القرار للمخول فقط');
        const note = text('decision_note');
        if (!note) throw badRequest('الحقل «القرار» مطلوب', { field: 'decision_note' });
        return patch(ctx, r, { decision_note: note, decided_by: ctx.user.id, decided_at: nowIso(), status: 'archived' }, 'decide');
      }
      case 'archive':
        if (!p.archive) throw forbidden();
        return patch(ctx, r, { status: 'archived' }, 'status_change');
      case 'update': {
        if (!p.edit) throw forbidden();
        const changes: Record<string, string | number | null> = {};
        if (body.end_date !== undefined) {
          const end = body.end_date ? String(body.end_date) : null;
          if (end && (!isValidIsoDate(end) || end < r.start_date)) throw badRequest('تاريخ الانتهاء غير صالح', { field: 'end_date' });
          changes.end_date = end;
        }
        if (body.description !== undefined) {
          if (!text('description')) throw badRequest('الحقل «الوصف» مطلوب', { field: 'description' });
          changes.description = text('description');
        }
        if (body.repetition_note !== undefined) changes.repetition_note = text('repetition_note') || null;
        if (!Object.keys(changes).length) return r;
        return patch(ctx, r, changes, 'update');
      }
      default:
        throw notFound();
    }
  });
}
