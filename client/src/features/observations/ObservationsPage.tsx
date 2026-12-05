import { useQuery } from '@tanstack/react-query';
import { CheckCheck, Download, MessageSquareReply, Plus, RotateCcw, Send, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { OBS_SEVERITY_LABELS, OBS_STATUS_LABELS, OBS_TYPE_LABELS, type ObsSeverity, type ObsStatus, type ObsType } from '@shared/domain';
import { ActionDialog, type ActionSpec } from '../../components/ActionDialog';
import { AttachmentList, AttachmentUpload, type AttachmentDto } from '../../components/Attachments';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer, DrawerSection } from '../../components/Drawer';
import { FilterBar } from '../../components/FilterBar';
import { RecordSummary } from '../../components/RecordSummary';
import { Badge, DueChip, StatusBadge } from '../../components/StatusBadge';
import { Stepper } from '../../components/Stepper';
import { Timeline, type AuditEntry, type CommentEntry } from '../../components/Timeline';
import { Button, Card, ErrorState, KeyValue, LoadingRegion, PageHeader, Skeleton, Tabs } from '../../components/ui';
import { apiGet, apiSend } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtDateTime } from '../../lib/format';
import { unitField, useReference } from '../../lib/reference';
import { OBS_STATUS_TONE } from '../../lib/tones';
import { KPI_LABELS, buildChips, useList } from '../../lib/useList';

interface ObsRow {
  id: number;
  ref: string;
  type: ObsType;
  site_id: string;
  site_name: string;
  org_unit_name: string | null;
  location_detail: string | null;
  department_name: string | null;
  severity: ObsSeverity;
  description: string;
  responsible_party: string;
  follow_up_name: string | null;
  due_date: string | null;
  next_step: string | null;
  corrective_action: string | null;
  second_party_reply: string | null;
  verification_result: string | null;
  status: ObsStatus;
  closed_date: string | null;
  reopen_count: number;
  created_by_name: string;
  created_date: string;
  updated_at: string;
  is_overdue: number;
  overdue_days: number | null;
  days_left: number | null;
}

interface ObsDetail {
  record: ObsRow;
  linkedTransactions: { id: number; ref: string; subject: string; status: string }[];
  facts: { id: number; ref: string; clause: string; status: string }[];
  attachments: AttachmentDto[];
  comments: CommentEntry[];
  timeline: AuditEntry[];
  permissions: Record<'assign' | 'reply' | 'submitForVerification' | 'verify' | 'reopen' | 'edit', boolean>;
}

const TABS = [
  { key: 'all', label: 'الكل' },
  { key: 'open', label: 'مفتوحة' },
  { key: 'assigned', label: 'مسندة' },
  { key: 'awaiting_verification', label: 'بانتظار التحقق' },
  { key: 'closed', label: 'مغلقة' },
  { key: 'reopened', label: 'معاد فتحها' },
];

const SEVERITY_TONE = { low: 'neutral', medium: 'info', high: 'warning', critical: 'danger' } as const;
const opts = (m: Record<string, string>) => Object.entries(m).map(([value, label]) => ({ value, label }));

function ObsDue({ r }: { r: ObsRow }) {
  return (
    <DueChip
      dueDate={r.due_date}
      isOverdue={r.is_overdue}
      overdueDays={r.overdue_days}
      daysLeft={r.days_left}
      closed={r.status === 'closed'}
      closedLabel="مغلقة"
      closedDate={r.closed_date}
      waitingOn={r.status === 'assigned' || r.status === 'reopened' ? 'الطرف الثاني' : r.status === 'awaiting_verification' ? 'تحقق الطرف الأول' : null}
    />
  );
}

export function ObservationsPage() {
  const list = useList<ObsRow>('/observations');
  const ref = useReference();
  const { can, user } = useAuth();
  const [action, setAction] = useState<ActionSpec | null>(null);
  const p = list.params;

  const columns: Column<ObsRow>[] = [
    { key: 'ref', header: 'الرقم', sortKey: 'ref', render: (r) => <span className="ref">{r.ref}</span>, className: 'w-32' },
    { key: 'type', header: 'النوع', sortKey: 'type', render: (r) => OBS_TYPE_LABELS[r.type] },
    {
      key: 'site',
      header: 'الموقع / الموقع التفصيلي',
      render: (r) => (
        <div>
          <span>{r.site_name}</span>
          <span className="block text-xs text-muted">{r.location_detail}</span>
        </div>
      ),
    },
    { key: 'sev', header: 'الأهمية', sortKey: 'severity', render: (r) => <Badge tone={SEVERITY_TONE[r.severity]} icon={null}>{OBS_SEVERITY_LABELS[r.severity]}</Badge> },
    { key: 'owner', header: 'المسؤول', render: (r) => <span className="text-xs">{r.responsible_party}</span> },
    {
      key: 'due',
      header: 'الموعد',
      sortKey: 'due_date',
      numeric: true,
      render: (r) => (
        <div className="flex flex-col items-start gap-1">
          {fmtDate(r.due_date)}
          {r.status !== 'closed' && (r.is_overdue || (r.days_left !== null && r.days_left <= 7)) ? <ObsDue r={r} /> : null}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'الحالة',
      sortKey: 'status',
      render: (r) => (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge label={OBS_STATUS_LABELS[r.status]} tone={OBS_STATUS_TONE[r.status]} />
          {r.reopen_count > 0 && <span className="text-xs text-muted">أعيد فتحها {r.reopen_count}×</span>}
        </div>
      ),
    },
    { key: 'updated', header: 'آخر تحديث', sortKey: 'updated_at', numeric: true, render: (r) => fmtDate(r.updated_at) },
  ];

  const chips = buildChips(p, {
    kpi: { label: 'المؤشر', values: KPI_LABELS },
    type: { label: 'النوع', values: OBS_TYPE_LABELS },
    severity: { label: 'الأهمية', values: OBS_SEVERITY_LABELS },
    owner: { label: 'المتابع', values: Object.fromEntries((ref.data?.users ?? []).map((u) => [String(u.id), u.name])) },
    overdue: { label: 'متأخرة', values: { '1': 'نعم' } },
  });
  const clear = { kpi: null, type: null, severity: null, owner: null, overdue: null, q: null };

  const openCreate = () =>
    setAction({
      title: 'إضافة ملاحظة',
      confirmLabel: 'إضافة ملاحظة',
      successMessage: 'تمت إضافة الملاحظة',
      fields: [
        { name: 'type', label: 'النوع', type: 'select', required: true, options: opts(OBS_TYPE_LABELS) },
        { name: 'site_id', label: 'الموقع', type: 'select', required: true, options: (ref.data?.sites ?? []).filter((s) => s.allowed).map((s) => ({ value: s.id, label: s.name })), defaultValue: p.site ?? '' },
        unitField(ref.data, user, p.unit),
        { name: 'location_detail', label: 'الموقع التفصيلي', type: 'text' },
        { name: 'department_id', label: 'المجال', type: 'select', options: (ref.data?.departments ?? []).map((d) => ({ value: String(d.id), label: d.name })) },
        { name: 'severity', label: 'الأهمية', type: 'select', required: true, options: opts(OBS_SEVERITY_LABELS) },
        { name: 'description', label: 'الوصف', type: 'textarea', required: true },
        { name: 'responsible_party', label: 'الجهة المسؤولة', type: 'text', required: true, defaultValue: 'الطرف الثاني — مدير الموقع' },
        { name: 'due_date', label: 'الموعد المستهدف', type: 'date', required: true },
        { name: 'corrective_action', label: 'الإجراء التصحيحي المطلوب', type: 'textarea' },
      ],
      submit: async (v) => {
        const o = await apiSend<ObsRow>('POST', '/observations', v);
        list.openRecord(o.id);
      },
    });

  // «+ ملاحظة ميدانية» on the dashboard links here with ?new=1 to open the create form directly.
  const wantsNew = p.new === '1';
  useEffect(() => {
    if (!wantsNew || !ref.data) return;
    list.set({ new: null }, { resetPage: false, replace: true });
    if (can('records.create')) openCreate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsNew, ref.data]);

  return (
    <div>
      <PageHeader
        title="الملاحظات والإجراءات التصحيحية"
        context="ملاحظات الزيارات الميدانية من تسجيلها حتى رد الطرف الثاني والتحقق والإغلاق."
        actions={
          <>
            <a href={list.exportUrl} className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-subtle">
              <Download className="size-4" aria-hidden /> تصدير CSV
            </a>
            {can('records.create') && (
              <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={openCreate}>
                إضافة ملاحظة
              </Button>
            )}
          </>
        }
      />
      <Card>
        <div className="px-4 pt-2">
          <Tabs label="حالات الملاحظات" tabs={TABS} value={p.tab ?? 'all'} onChange={(v) => list.set({ tab: v === 'all' ? null : v })} />
        </div>
        <FilterBar
          q={p.q ?? ''}
          onQ={(v) => list.setFilter('q', v || null)}
          placeholder="بحث بالرقم أو الوصف أو الموقع التفصيلي"
          filters={[
            { key: 'type', label: 'النوع', options: opts(OBS_TYPE_LABELS) },
            { key: 'severity', label: 'الأهمية', options: opts(OBS_SEVERITY_LABELS) },
            { key: 'owner', label: 'المتابع', options: (ref.data?.users ?? []).map((u) => ({ value: String(u.id), label: u.name })) },
          ]}
          values={p}
          onChange={list.setFilter}
          chips={chips}
          onClearAll={() => list.set(clear)}
          total={list.query.data?.total}
        />
        <DataTable
          {...list.tableProps}
          columns={columns}
          caption="قائمة الملاحظات"
          rowKey={(r) => r.id}
          rowLabel={(r) => `${r.ref} — ${r.description}`}
          onRowClick={(r) => list.openRecord(r.id)}
          selectedKey={list.selectedId}
          emptyDescription={chips.length ? 'لا توجد ملاحظات تطابق عوامل التصفية الحالية. امسح الفلاتر لعرض الكل.' : 'لا توجد ملاحظات بعد. سجّل أول ملاحظة ميدانية لتبدأ متابعتها.'}
          emptyAction={
            chips.length ? (
              <Button onClick={() => list.set(clear)}>مسح الفلاتر</Button>
            ) : can('records.create') ? (
              <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={openCreate}>
                إضافة ملاحظة
              </Button>
            ) : undefined
          }
          card={(r) => ({
            title: (
              <>
                <span className="ref ml-2 text-muted">{r.ref}</span>
                {r.description}
              </>
            ),
            badges: (
              <>
                <StatusBadge label={OBS_STATUS_LABELS[r.status]} tone={OBS_STATUS_TONE[r.status]} />
                <ObsDue r={r} />
              </>
            ),
            meta: (
              <>
                {r.site_name} · {r.responsible_party} · {r.next_step ?? '—'}
              </>
            ),
          })}
        />
      </Card>
      {list.selectedId && <ObservationDrawer id={list.selectedId} onClose={() => list.openRecord(null)} onAction={setAction} />}
      <ActionDialog spec={action} onClose={() => setAction(null)} />
    </div>
  );
}

function ObservationDrawer({ id, onClose, onAction }: { id: number; onClose: () => void; onAction: (a: ActionSpec) => void }) {
  const q = useQuery({ queryKey: ['/observations', id], queryFn: () => apiGet<ObsDetail>(`/observations/${id}`) });
  const d = q.data;
  const r = d?.record;
  const act = (name: string, body: Record<string, unknown>) => apiSend('POST', `/observations/${id}/actions/${name}`, body);
  const stepKey = r ? (r.status === 'reopened' ? 'open' : r.status) : 'open';

  const actions = r && d && (
    <>
      {d.permissions.assign && (
        <Button
          size="sm"
          icon={<UserPlus className="size-4" aria-hidden />}
          onClick={() =>
            onAction({
              title: `إسناد ${r.ref}`,
              confirmLabel: 'إسناد',
              successMessage: 'أُسندت الملاحظة للطرف الثاني',
              fields: [
                { name: 'responsible_party', label: 'الجهة المسؤولة', type: 'text', required: true, defaultValue: r.responsible_party },
                { name: 'corrective_action', label: 'الإجراء التصحيحي المطلوب', type: 'textarea', required: true, defaultValue: r.corrective_action ?? '' },
                { name: 'due_date', label: 'الموعد المستهدف', type: 'date', required: true, defaultValue: r.due_date ?? '' },
              ],
              submit: (v) => act('assign', v),
            })
          }
        >
          إسناد
        </Button>
      )}
      {d.permissions.reply && (
        <Button
          size="sm"
          icon={<MessageSquareReply className="size-4 flip-rtl" aria-hidden />}
          onClick={() =>
            onAction({
              title: 'تسجيل رد الطرف الثاني',
              confirmLabel: 'رفع رد',
              successMessage: 'سُجل رد الطرف الثاني',
              fields: [{ name: 'reply', label: 'رد الطرف الثاني والإجراء المتخذ', type: 'textarea', required: true }],
              submit: (v) => act('reply', v),
            })
          }
        >
          رفع رد
        </Button>
      )}
      {d.permissions.submitForVerification && (
        <Button size="sm" icon={<Send className="size-4 flip-rtl" aria-hidden />} onClick={() => onAction({ title: 'إحالة للتحقق', confirmLabel: 'إحالة للتحقق', successMessage: 'أُحيلت الملاحظة للتحقق', fields: [], summary: `إحالة ${r.ref} لتحقق مشرف الطرف الأول ميدانياً.`, submit: () => act('submit_verification', {}) })}>
          إحالة للتحقق
        </Button>
      )}
      {d.permissions.verify && (
        <>
          <Button
            size="sm"
            variant="primary"
            icon={<CheckCheck className="size-4" aria-hidden />}
            onClick={() =>
              onAction({
                title: 'التحقق والإغلاق',
                confirmLabel: 'إغلاق',
                successMessage: 'تم التحقق وإغلاق الملاحظة',
                summary: `تأكيد التحقق الميداني من معالجة ${r.ref} وإغلاقها بتاريخ اليوم.`,
                fields: [{ name: 'result', label: 'نتيجة التحقق', type: 'textarea', required: true }],
                submit: (v) => act('verify', { ...v, passed: true }),
              })
            }
          >
            تحقق وإغلاق
          </Button>
          <Button
            size="sm"
            variant="danger-outline"
            onClick={() =>
              onAction({
                title: 'رفض التحقق',
                confirmLabel: 'إعادة فتح',
                variant: 'danger',
                successMessage: 'أعيد فتح الملاحظة لعدم اكتمال المعالجة',
                fields: [{ name: 'result', label: 'نتيجة التحقق (سبب الرفض)', type: 'textarea', required: true }],
                submit: (v) => act('verify', { ...v, passed: false }),
              })
            }
          >
            المعالجة غير مكتملة
          </Button>
        </>
      )}
      {d.permissions.reopen && (
        <Button
          size="sm"
          variant="danger-outline"
          icon={<RotateCcw className="size-4" aria-hidden />}
          onClick={() =>
            onAction({
              title: 'إعادة فتح الملاحظة',
              confirmLabel: 'إعادة فتح',
              variant: 'danger',
              successMessage: 'أعيد فتح الملاحظة مع حفظ سجل الإغلاق السابق',
              summary: `إعادة فتح ${r.ref}. يبقى الإغلاق السابق محفوظاً في السجل.`,
              fields: [{ name: 'reason', label: 'سبب إعادة الفتح', type: 'textarea', required: true }],
              submit: (v) => act('reopen', v),
            })
          }
        >
          إعادة فتح
        </Button>
      )}
    </>
  );

  return (
    <Drawer
      open
      onClose={onClose}
      typeLabel={r ? `ملاحظة — ${OBS_TYPE_LABELS[r.type]}` : 'ملاحظة'}
      reference={r?.ref}
      title={r?.description ?? '…'}
      status={
        r && (
          <>
            <StatusBadge label={OBS_STATUS_LABELS[r.status]} tone={OBS_STATUS_TONE[r.status]} />
            <Badge tone={SEVERITY_TONE[r.severity]} icon={null}>
              الأهمية: {OBS_SEVERITY_LABELS[r.severity]}
            </Badge>
            {r.reopen_count > 0 && <Badge tone="warning">أعيد فتحها {r.reopen_count}×</Badge>}
          </>
        )
      }
      actions={actions}
    >
      {q.isLoading && (
        <LoadingRegion>
          <Skeleton className="h-40" />
        </LoadingRegion>
      )}
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} compact />}
      {r && d && (
        <>
          <DrawerSection title="الملخص">
            {r.is_overdue ? (
              <div className="mb-3">
                <ObsDue r={r} />
              </div>
            ) : null}
            <Stepper
              label="مسار الملاحظة"
              current={stepKey}
              steps={[
                { key: 'open', label: r.status === 'reopened' ? OBS_STATUS_LABELS.reopened : OBS_STATUS_LABELS.open, date: r.created_date, actor: r.created_by_name },
                { key: 'assigned', label: OBS_STATUS_LABELS.assigned },
                { key: 'replied', label: OBS_STATUS_LABELS.replied },
                { key: 'awaiting_verification', label: OBS_STATUS_LABELS.awaiting_verification },
                { key: 'closed', label: OBS_STATUS_LABELS.closed, date: r.closed_date },
              ]}
            />
            <div className="mt-3">
              <RecordSummary
                open={r.status !== 'closed'}
                owner={r.responsible_party}
                dueDate={r.due_date}
                dueChip={r.status !== 'closed' ? <ObsDue r={r} /> : null}
                nextStep={r.status === 'closed' ? null : r.next_step}
                site={`${r.site_name}${r.location_detail ? ` — ${r.location_detail}` : ''}`}
                unit={r.org_unit_name}
                extra={<KeyValue label="المتابع من الطرف الأول">{r.follow_up_name}</KeyValue>}
              />
            </div>
          </DrawerSection>
          <DrawerSection title="الإجراء التصحيحي والتحقق">
            <dl className="grid grid-cols-1 gap-3">
              <KeyValue label="الإجراء التصحيحي المطلوب">{r.corrective_action}</KeyValue>
              <KeyValue label="رد الطرف الثاني">{r.second_party_reply}</KeyValue>
              <KeyValue label="نتيجة التحقق">{r.verification_result}</KeyValue>
              <div className="grid grid-cols-3 gap-3">
                <KeyValue label="تاريخ الرصد">
                  <span className="num">{fmtDate(r.created_date)}</span>
                </KeyValue>
                <KeyValue label="تاريخ الإغلاق">
                  <span className="num">{fmtDate(r.closed_date)}</span>
                </KeyValue>
                <KeyValue label="مرات إعادة الفتح">
                  <span className="num">{r.reopen_count}</span>
                </KeyValue>
              </div>
              <KeyValue label="آخر تحديث">
                <span className="num">{fmtDateTime(r.updated_at)}</span>
              </KeyValue>
            </dl>
          </DrawerSection>
          <DrawerSection title="الأدلة والمرفقات">
            {(['opening', 'reply', 'verification'] as const).map((stage) => {
              const items = d.attachments.filter((a) => (a.stage ?? 'opening') === stage);
              const label = stage === 'opening' ? 'عند الفتح' : stage === 'reply' ? 'عند الرد' : 'عند التحقق';
              return (
                <div key={stage} className="mb-4">
                  <h4 className="mb-2 text-xs font-semibold text-muted">{label}</h4>
                  <AttachmentList items={items} />
                  {d.permissions.edit && <AttachmentUpload recordType="observation" recordId={id} stage={stage} invalidate={['/observations', id]} label={`إرفاق ملف (${label})`} />}
                </div>
              );
            })}
          </DrawerSection>
          <DrawerSection title="السجلات المرتبطة">
            <ul className="flex flex-col gap-2 text-sm">
              {d.linkedTransactions.map((t) => (
                <li key={t.id}>
                  <Link className="text-primary hover:underline" to={`/transactions?id=${t.id}`}>
                    معاملة: <span className="ref">{t.ref}</span> — {t.subject}
                  </Link>
                </li>
              ))}
              {d.facts.map((f) => (
                <li key={f.id}>
                  <Link className="text-primary hover:underline" to={`/facts?id=${f.id}`}>
                    واقعة تعاقدية: <span className="ref">{f.ref}</span> — {f.clause}
                  </Link>
                </li>
              ))}
              {!d.linkedTransactions.length && !d.facts.length && <li className="text-muted">لا توجد سجلات مرتبطة.</li>}
            </ul>
          </DrawerSection>
          <DrawerSection title="سجل الإجراءات والتدقيق">
            <Timeline audit={d.timeline} comments={d.comments} />
          </DrawerSection>
        </>
      )}
    </Drawer>
  );
}
