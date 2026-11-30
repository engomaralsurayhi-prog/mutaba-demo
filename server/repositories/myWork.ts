import { DUE_SOON_DAYS, OBS_STATUS_LABELS, TX_STATUS_LABELS } from '../../shared/domain';
import type { MyWorkChip, MyWorkItem, MyWorkPart, MyWorkResponse } from '../../shared/types';
import { can } from '../auth/session';
import { all } from '../db/connection';
import { nowIso } from '../lib/dates';
import { makeListQuery, type Ctx } from './common';
import { countDeliverables } from './deliverables';
import { countFacts } from './facts';
import { countObservations, listObservations } from './observations';
import { countTransactions, listTransactions } from './transactions';

/**
 * "ما المطلوب مني الآن" — the personal action panel at the top of the dashboard.
 *
 * Every chip is split into parts, one per module list. Each part's count is computed with exactly
 * the query its drill-down link reproduces (owner + kpi + site, all periods), so a part's number
 * always equals the total of the list it opens (criterion #1). All queries go through the scoped
 * repositories, so nothing outside the user's scope is counted (criterion #3).
 *
 * - Most roles: records assigned to me (transactions owner = me; observations follow-up = me).
 * - Approver: the third chip is "بانتظار قرارك" — deliverables awaiting my approval + facts presented to the authorized.
 * - Leader (executive view): overdue / due-soon across the scope, and facts awaiting the authorized decision.
 */
export function myWork(ctx: Ctx, opts: { site?: string } = {}): MyWorkResponse {
  const site = opts.site;
  const me = String(ctx.user.id);
  const role = ctx.user.role;
  const executive = role === 'leader';
  const owner = executive ? undefined : me;

  const txOk = ctx.scope.canType('transaction');
  const obOk = ctx.scope.canType('observation');
  const dlOk = ctx.scope.canType('deliverable') && role !== 'executor';
  const factOk = ctx.scope.canType('fact') && can(ctx.user, 'facts.view');

  const href = (path: string, params: Record<string, string | undefined>): string => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
    const s = sp.toString();
    return s ? `${path}?${s}` : path;
  };
  const q = (kpi: string, o: string | undefined) => makeListQuery(ctx.today, { site, kpi, owner: o });

  const txPart = (kpi: string, label: string, o = owner): MyWorkPart => ({
    module: 'transaction',
    label,
    count: countTransactions(ctx, q(kpi, o)),
    link: href('/transactions', { site, owner: o, kpi }),
  });
  const obPart = (kpi: string, label: string, o = owner): MyWorkPart => ({
    module: 'observation',
    label,
    count: countObservations(ctx, q(kpi, o)),
    link: href('/observations', { site, owner: o, kpi }),
  });
  const dlPart = (kpi: string, label: string, o = owner): MyWorkPart => ({
    module: 'deliverable',
    label,
    count: countDeliverables(ctx, q(kpi, o)),
    link: href('/deliverables', { site, owner: o, kpi }),
  });
  const factPart = (kpi: string, label: string): MyWorkPart => ({
    module: 'fact',
    label,
    count: countFacts(ctx, makeListQuery(ctx.today, { site, kpi })),
    link: href('/facts', { site, kpi }),
  });

  const chip = (key: MyWorkChip['key'], label: string, tone: MyWorkChip['tone'], hint: string, parts: MyWorkPart[]): MyWorkChip => ({
    key,
    label,
    tone,
    hint,
    parts,
    count: parts.reduce((a, p) => a + p.count, 0),
  });

  const overdueParts: MyWorkPart[] = [];
  const soonParts: MyWorkPart[] = [];
  if (txOk) {
    overdueParts.push(txPart('overdue', 'معاملات ومهام'));
    soonParts.push(txPart('due_soon', 'معاملات ومهام'));
  }
  if (obOk) {
    overdueParts.push(obPart('overdue', 'ملاحظات ميدانية'));
    soonParts.push(obPart('due_soon', 'ملاحظات ميدانية'));
  }

  const decisionRole = role === 'leader' || role === 'approver';
  const awaitingParts: MyWorkPart[] = [];
  if (role === 'approver') {
    if (dlOk) awaitingParts.push(dlPart('awaiting_approval', 'مخرجات بانتظار اعتمادك', me));
    if (factOk) awaitingParts.push(factPart('presented', 'وقائع معروضة على المخول'));
  } else if (role === 'leader') {
    if (factOk) awaitingParts.push(factPart('presented', 'وقائع معروضة على المخول'));
  } else {
    if (txOk) awaitingParts.push(txPart('fp_open', 'معاملات ومهام الإجراء فيها عليك', me));
    if (obOk && can(ctx.user, 'records.assign')) awaitingParts.push(obPart('awaiting_verification', 'ملاحظات بانتظار تحققك', me));
  }

  const chips: MyWorkChip[] = [
    chip(
      'overdue',
      executive ? 'متأخرة في نطاقك' : 'متأخرة عليّ',
      'danger',
      executive ? 'سجلات مفتوحة تجاوزت موعدها في المواقع المصرح لك بها' : 'سجلات مسندة إليك تجاوزت موعدها',
      overdueParts,
    ),
    chip(
      'due_soon',
      `تستحق خلال ${DUE_SOON_DAYS} أيام`,
      'warning',
      executive ? 'سجلات مفتوحة يحين موعدها قريباً في نطاقك' : 'سجلات مسندة إليك يحين موعدها قريباً',
      soonParts,
    ),
    chip(
      'awaiting',
      decisionRole ? 'بانتظار قرارك' : 'بانتظار إجرائي',
      'info',
      decisionRole ? 'سجلات تنتظر قرارك بصفتك المخول' : 'سجلات مسندة إليك والخطوة التالية فيها على الطرف الأول',
      awaitingParts,
    ),
  ];

  // Top 5: the most urgent open records (overdue first — earliest due date — then soonest; undated last).
  const items: MyWorkItem[] = [];
  if (txOk) {
    for (const t of listTransactions(ctx, makeListQuery(ctx.today, { site, owner, kpi: 'open', pageSize: 5 })).rows) {
      items.push({
        module: 'transaction',
        moduleLabel: 'معاملة',
        id: t.id,
        ref: t.ref,
        title: t.subject,
        site_name: t.site_name,
        due_date: t.due_date,
        is_overdue: t.is_overdue,
        overdue_days: t.overdue_days,
        days_left: t.days_left,
        status_label: TX_STATUS_LABELS[t.status],
        next_step: t.next_step,
        owner_name: t.owner_name,
        link: href('/transactions', { site, id: String(t.id) }),
      });
    }
  }
  if (obOk) {
    for (const o of listObservations(ctx, makeListQuery(ctx.today, { site, owner, kpi: 'open', pageSize: 5 })).rows) {
      items.push({
        module: 'observation',
        moduleLabel: 'ملاحظة',
        id: o.id,
        ref: o.ref,
        title: o.description,
        site_name: o.site_name,
        due_date: o.due_date,
        is_overdue: o.is_overdue,
        overdue_days: o.overdue_days,
        days_left: o.days_left,
        status_label: OBS_STATUS_LABELS[o.status],
        next_step: o.next_step,
        owner_name: o.follow_up_name,
        link: href('/observations', { site, id: String(o.id) }),
      });
    }
  }
  items.sort((a, b) => {
    if (a.due_date === b.due_date) return a.ref < b.ref ? -1 : 1;
    if (!a.due_date) return 1;
    if (!b.due_date) return -1;
    return a.due_date < b.due_date ? -1 : 1;
  });

  return {
    generatedAt: nowIso(),
    today: ctx.today,
    mode: executive ? 'executive' : 'personal',
    scopeText: scopeText(ctx),
    chips,
    topTitle: executive ? 'أهم 5 سجلات في نطاقك الآن' : 'أهم 5 مهام الآن',
    top: items.slice(0, 5),
    actions: {
      newTask: txOk && can(ctx.user, 'records.create'),
      newObservation: obOk && can(ctx.user, 'records.create'),
      receiveDeliverable: dlOk && can(ctx.user, 'deliverable.review'),
    },
  };
}

function scopeText(ctx: Ctx): string {
  if (ctx.scope.allSites) return 'كل المواقع';
  const ids = ctx.user.scope.sites;
  if (!ids.length) return 'لا توجد مواقع مصرح بها';
  const names = all<{ id: string; name: string }>(ctx.db, `SELECT id, name FROM sites WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY sort`, ids);
  return names.map((n) => n.name).join('، ');
}
