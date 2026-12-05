import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, CheckCheck, Download, ListPlus, MessageSquareReply, Plus, RefreshCw, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  NEXT_PARTY_LABELS,
  PRIORITY_LABELS,
  TX_STATUS_LABELS,
  TX_TYPE_LABELS,
  type NextParty,
  type Priority,
  type TxStatus,
  type TxType,
} from '@shared/domain';
import { ActionDialog, type ActionSpec } from '../../components/ActionDialog';
import { AttachmentList, AttachmentUpload, type AttachmentDto } from '../../components/Attachments';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer, DrawerSection } from '../../components/Drawer';
import { FilterBar } from '../../components/FilterBar';
import { RecordSummary } from '../../components/RecordSummary';
import { DueChip, StatusBadge, WaitingChip } from '../../components/StatusBadge';
import { Stepper } from '../../components/Stepper';
import { Timeline, type AuditEntry, type CommentEntry } from '../../components/Timeline';
import { Button, Card, ErrorState, KeyValue, LoadingRegion, PageHeader, Skeleton, Tabs } from '../../components/ui';
import { apiGet, apiSend } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate } from '../../lib/format';
import { unitField, useReference } from '../../lib/reference';
import { TX_STATUS_TONE } from '../../lib/tones';
import { KPI_LABELS, buildChips, useList } from '../../lib/useList';

export interface TxRow {
  id: number;
  ref: string;
  subject: string;
  type: TxType;
  site_id: string;
  site_name: string;
  org_unit_name: string | null;
  department_id: number | null;
  department_name: string | null;
  related_party: string | null;
  received_date: string;
  due_date: string | null;
  priority: Priority;
  owner_id: number | null;
  owner_name: string | null;
  next_party: NextParty;
  next_party_name: string | null;
  next_step: string | null;
  status: TxStatus;
  notes: string | null;
  closed_date: string | null;
  outcome: string | null;
  meeting_id: number | null;
  deliverable_id: number | null;
  observation_id: number | null;
  is_overdue: number;
  overdue_days: number | null;
  days_left: number | null;
  updated_at: string;
}

interface TxDetail {
  record: TxRow;
  decisions: { id: number; text: string; task_id: number | null; task_ref: string | null; task_status: string | null; task_owner_name: string | null; task_due_date: string | null }[];
  linked: { kind: string; id: number; ref: string; title: string; status: string }[];
  attachments: AttachmentDto[];
  comments: CommentEntry[];
  timeline: AuditEntry[];
  permissions: Record<'assign' | 'transfer' | 'updateStatus' | 'reply' | 'close' | 'edit' | 'addDecision' | 'convertDecision', boolean>;
}

const TABS: { key: string; label: string }[] = [
  { key: 'all', label: 'الكل' },
  { key: 'incoming', label: 'وارد' },
  { key: 'outgoing', label: 'صادر' },
  { key: 'internal', label: 'داخلي' },
  { key: 'task', label: 'مهام' },
  { key: 'meeting', label: 'اجتماعات' },
  { key: 'decision', label: 'قرارات' },
];

const opts = (m: Record<string, string>) => Object.entries(m).map(([value, label]) => ({ value, label }));

function partyText(r: Pick<TxRow, 'next_party' | 'next_party_name'>): string {
  return r.next_party_name || NEXT_PARTY_LABELS[r.next_party];
}

export function TxDue({ r }: { r: TxRow }) {
  return (
    <DueChip
      dueDate={r.due_date}
      isOverdue={r.is_overdue}
      overdueDays={r.overdue_days}
      daysLeft={r.days_left}
      closed={r.status === 'completed'}
      closedDate={r.closed_date}
      waitingOn={r.next_party !== 'first_party' ? partyText(r) : null}
    />
  );
}

export function TransactionsPage() {
  const list = useList<TxRow>('/transactions');
  const ref = useReference();
  const { can, user } = useAuth();
  const [action, setAction] = useState<ActionSpec | null>(null);
  const p = list.params;

  const columns: Column<TxRow>[] = [
    { key: 'ref', header: 'الرقم المرجعي', sortKey: 'ref', render: (r) => <span className="ref">{r.ref}</span>, className: 'w-36' },
    { key: 'subject', header: 'الموضوع', sortKey: 'subject', render: (r) => <span className="line-clamp-2 font-medium">{r.subject}</span> },
    { key: 'type', header: 'النوع', sortKey: 'type', render: (r) => TX_TYPE_LABELS[r.type] },
    { key: 'site', header: 'الموقع', render: (r) => r.site_name },
    {
      key: 'status',
      header: 'الحالة',
      sortKey: 'status',
      render: (r) => (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge label={TX_STATUS_LABELS[r.status]} tone={TX_STATUS_TONE[r.status]} />
          {r.is_overdue ? <TxDue r={r} /> : null}
        </div>
      ),
    },
    { key: 'owner', header: 'المسؤول الحالي', render: (r) => r.owner_name ?? <span className="text-warning">غير محدد</span> },
    {
      key: 'due',
      header: 'الموعد المستهدف',
      sortKey: 'due_date',
      numeric: true,
      render: (r) => (
        <div className="flex flex-col items-start gap-1">
          <span>{fmtDate(r.due_date)}</span>
          {!r.is_overdue && r.status !== 'completed' && r.days_left !== null && r.days_left <= 7 ? <TxDue r={r} /> : null}
        </div>
      ),
    },
    {
      key: 'next',
      header: 'الخطوة التالية',
      render: (r) =>
        r.status === 'completed' ? (
          <span className="text-muted">—</span>
        ) : (
          <div className="flex flex-col items-start gap-1">
            <span className="line-clamp-2 text-sm">{r.next_step ?? <span className="text-warning">غير محددة</span>}</span>
            {r.next_party !== 'first_party' && <WaitingChip party={partyText(r)} />}
          </div>
        ),
    },
  ];

  const chips = buildChips(p, {
    kpi: { label: 'المؤشر', values: KPI_LABELS },
    status: { label: 'الحالة', values: TX_STATUS_LABELS },
    priority: { label: 'الأولوية', values: PRIORITY_LABELS },
    owner: { label: 'المسؤول', values: Object.fromEntries((ref.data?.users ?? []).map((u) => [String(u.id), u.name])) },
    department: { label: 'المجال', values: Object.fromEntries((ref.data?.departments ?? []).map((d) => [String(d.id), d.name])) },
    overdue: { label: 'متأخرة', values: { '1': 'نعم' } },
    deliverable: { label: 'مرتبطة بمخرج' },
    meeting: { label: 'مرتبطة باجتماع' },
  });

  const openCreate = () =>
    setAction({
      title: 'إنشاء معاملة',
      confirmLabel: 'إنشاء معاملة',
      successMessage: 'تم إنشاء المعاملة',
      fields: [
        { name: 'subject', label: 'الموضوع', type: 'text', required: true },
        { name: 'type', label: 'النوع', type: 'select', required: true, options: opts(TX_TYPE_LABELS), defaultValue: p.tab && p.tab !== 'all' ? p.tab : '' },
        {
          name: 'site_id',
          label: 'الموقع',
          type: 'select',
          required: true,
          options: (ref.data?.sites ?? []).filter((s) => s.allowed).map((s) => ({ value: s.id, label: s.name })),
          defaultValue: p.site ?? '',
        },
        unitField(ref.data, user, p.unit),
        { name: 'department_id', label: 'المجال', type: 'select', options: (ref.data?.departments ?? []).map((d) => ({ value: String(d.id), label: d.name })) },
        { name: 'related_party', label: 'الجهة ذات العلاقة', type: 'text' },
        { name: 'owner_id', label: 'المسؤول', type: 'user', required: true, roles: ['supervisor', 'executor', 'approver', 'leader'] },
        { name: 'due_date', label: 'الموعد المستهدف', type: 'date', required: true },
        { name: 'priority', label: 'الأولوية', type: 'select', options: opts(PRIORITY_LABELS), defaultValue: 'medium' },
        { name: 'next_step', label: 'الخطوة التالية', type: 'text', required: true },
        { name: 'next_party', label: 'الجهة المطلوب منها الإجراء التالي', type: 'select', options: opts(NEXT_PARTY_LABELS), defaultValue: 'first_party' },
        { name: 'notes', label: 'ملاحظات', type: 'textarea' },
      ],
      submit: async (v) => {
        const created = await apiSend<TxRow>('POST', '/transactions', v);
        list.openRecord(created.id);
      },
    });

  // «+ مهمة جديدة» (top bar / dashboard) links here with ?new=1 to open the create form directly.
  const wantsNew = p.new === '1';
  useEffect(() => {
    if (!wantsNew || !ref.data) return;
    list.set({ new: null }, { resetPage: false, replace: true });
    if (can('records.create')) openCreate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsNew, ref.data]);

  const clearFilters = () => list.set({ kpi: null, status: null, priority: null, owner: null, department: null, overdue: null, q: null, deliverable: null, meeting: null });

  return (
    <div>
      <PageHeader
        title="المعاملات والمهام"
        context="كل الوارد والصادر والمهام والاجتماعات في مكان واحد، ومع كل سجل: المسؤول والموعد والخطوة التالية."
        actions={
          <>
            <a href={list.exportUrl} className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-subtle">
              <Download className="size-4" aria-hidden /> تصدير CSV
            </a>
            {can('records.create') && (
              <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={openCreate}>
                معاملة جديدة
              </Button>
            )}
          </>
        }
      />
      <Card>
        <div className="px-4 pt-2">
          <Tabs label="أنواع المعاملات" tabs={TABS} value={p.tab ?? 'all'} onChange={(v) => list.set({ tab: v === 'all' ? null : v })} />
        </div>
        <FilterBar
          q={p.q ?? ''}
          onQ={(v) => list.setFilter('q', v || null)}
          filters={[
            { key: 'status', label: 'الحالة', options: opts(TX_STATUS_LABELS) },
            { key: 'priority', label: 'الأولوية', options: opts(PRIORITY_LABELS) },
            { key: 'owner', label: 'المسؤول', options: (ref.data?.users ?? []).map((u) => ({ value: String(u.id), label: u.name })) },
            { key: 'department', label: 'المجال', options: (ref.data?.departments ?? []).map((d) => ({ value: String(d.id), label: d.name })) },
          ]}
          values={p}
          onChange={list.setFilter}
          chips={chips}
          onClearAll={clearFilters}
          total={list.query.data?.total}
        />
        <DataTable
          {...list.tableProps}
          columns={columns}
          caption="قائمة المعاملات"
          rowKey={(r) => r.id}
          rowLabel={(r) => `${r.ref} — ${r.subject}`}
          onRowClick={(r) => list.openRecord(r.id)}
          selectedKey={list.selectedId}
          emptyDescription={chips.length ? 'لا توجد معاملات تطابق عوامل التصفية الحالية. امسح الفلاتر لعرض كل المعاملات.' : 'لا توجد معاملات بعد. أنشئ أول معاملة أو مهمة لتبدأ متابعتها.'}
          emptyAction={
            chips.length ? (
              <Button onClick={clearFilters}>مسح الفلاتر</Button>
            ) : can('records.create') ? (
              <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={openCreate}>
                معاملة جديدة
              </Button>
            ) : undefined
          }
          card={(r) => ({
            title: (
              <>
                <span className="ref ml-2 text-muted">{r.ref}</span>
                {r.subject}
              </>
            ),
            badges: (
              <>
                <StatusBadge label={TX_STATUS_LABELS[r.status]} tone={TX_STATUS_TONE[r.status]} />
                <TxDue r={r} />
              </>
            ),
            meta: (
              <>
                {r.owner_name ?? 'بلا مسؤول'} · <span className="num">{fmtDate(r.due_date)}</span> · {r.next_step ?? '—'}
              </>
            ),
          })}
        />
      </Card>
      {list.selectedId && <TransactionDrawer id={list.selectedId} onClose={() => list.openRecord(null)} onAction={setAction} onOpen={list.openRecord} />}
      <ActionDialog spec={action} onClose={() => setAction(null)} />
    </div>
  );
}

const TX_STEPS = (['new', 'under_review', 'assigned', 'awaiting_reply', 'completed'] as const).map((k) => ({ key: k, label: TX_STATUS_LABELS[k] }));

function TransactionDrawer({ id, onClose, onAction, onOpen }: { id: number; onClose: () => void; onAction: (a: ActionSpec) => void; onOpen: (id: number) => void }) {
  const q = useQuery({ queryKey: ['/transactions', id], queryFn: () => apiGet<TxDetail>(`/transactions/${id}`) });
  const d = q.data;
  const r = d?.record;
  const act = (name: string, body: Record<string, unknown>) => apiSend('POST', `/transactions/${id}/actions/${name}`, body);
  const statusOpts = (['new', 'under_review', 'assigned', 'awaiting_reply'] as const).map((s) => ({ value: s, label: TX_STATUS_LABELS[s] }));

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
              successMessage: 'تم إسناد المعاملة',
              fields: [
                { name: 'owner_id', label: 'المسؤول', type: 'user', required: true, defaultValue: r.owner_id ? String(r.owner_id) : '' },
                { name: 'due_date', label: 'الموعد المستهدف', type: 'date', required: true, defaultValue: r.due_date ?? '' },
                { name: 'next_step', label: 'الخطوة التالية', type: 'text', required: true, defaultValue: r.next_step ?? '' },
                { name: 'note', label: 'ملاحظة', type: 'textarea' },
              ],
              submit: (v) => act('assign', v),
            })
          }
        >
          إسناد
        </Button>
      )}
      {d.permissions.transfer && (
        <Button
          size="sm"
          icon={<ArrowLeftRight className="size-4" aria-hidden />}
          onClick={() =>
            onAction({
              title: `تحويل ${r.ref}`,
              confirmLabel: 'تحويل',
              successMessage: 'تم تحويل المعاملة',
              fields: [
                { name: 'owner_id', label: 'المسؤول الجديد', type: 'user', required: true },
                { name: 'next_party', label: 'الجهة المطلوب منها الإجراء', type: 'select', required: true, options: opts(NEXT_PARTY_LABELS), defaultValue: r.next_party },
                { name: 'next_party_name', label: 'اسم الجهة', type: 'text', defaultValue: r.next_party_name ?? '' },
                { name: 'next_step', label: 'الخطوة التالية', type: 'text', required: true },
                { name: 'note', label: 'سبب التحويل', type: 'textarea' },
              ],
              submit: (v) => act('transfer', v),
            })
          }
        >
          تحويل
        </Button>
      )}
      {d.permissions.updateStatus && (
        <Button
          size="sm"
          icon={<RefreshCw className="size-4" aria-hidden />}
          onClick={() =>
            onAction({
              title: `تحديث حالة ${r.ref}`,
              confirmLabel: 'تحديث الحالة',
              successMessage: 'تم تحديث الحالة',
              fields: [
                { name: 'status', label: 'الحالة', type: 'select', required: true, options: statusOpts, defaultValue: r.status },
                { name: 'next_party', label: 'الجهة المطلوب منها الإجراء', type: 'select', options: opts(NEXT_PARTY_LABELS), defaultValue: r.next_party },
                { name: 'next_party_name', label: 'اسم الجهة', type: 'text', defaultValue: r.next_party_name ?? '' },
                { name: 'next_step', label: 'الخطوة التالية', type: 'text', required: true, defaultValue: r.next_step ?? '' },
              ],
              submit: (v) => act('status', v),
            })
          }
        >
          تحديث الحالة
        </Button>
      )}
      {d.permissions.reply && (
        <Button
          size="sm"
          icon={<MessageSquareReply className="size-4 flip-rtl" aria-hidden />}
          onClick={() =>
            onAction({
              title: `رفع رد — ${r.ref}`,
              confirmLabel: 'رفع رد',
              successMessage: 'تم تسجيل الرد',
              fields: [
                { name: 'body', label: 'نص الرد', type: 'textarea', required: true },
                { name: 'status', label: 'الحالة بعد الرد', type: 'select', options: statusOpts, defaultValue: r.status },
                { name: 'next_step', label: 'الخطوة التالية', type: 'text', defaultValue: r.next_step ?? '' },
              ],
              submit: (v) => act('reply', v),
            })
          }
        >
          رفع رد
        </Button>
      )}
      {d.permissions.close && (
        <Button
          size="sm"
          variant="primary"
          className="mr-auto"
          icon={<CheckCheck className="size-4" aria-hidden />}
          onClick={() =>
            onAction({
              title: 'إغلاق المعاملة',
              confirmLabel: 'إغلاق',
              successMessage: 'تم إغلاق المعاملة',
              summary: (
                <>
                  سيتم إغلاق المعاملة <span className="ref">{r.ref}</span> «{r.subject}» بحالة «مكتملة» وتاريخ اليوم. لا يمكن التراجع إلا بمعاملة جديدة.
                </>
              ),
              fields: [{ name: 'outcome', label: 'نتيجة المعالجة', type: 'textarea', required: true }],
              submit: (v) => act('close', v),
            })
          }
        >
          إغلاق
        </Button>
      )}
    </>
  );

  return (
    <Drawer
      open
      onClose={onClose}
      typeLabel={r ? TX_TYPE_LABELS[r.type] : 'معاملة'}
      reference={r?.ref}
      title={r?.subject ?? '…'}
      status={
        r && (
          <>
            <StatusBadge label={TX_STATUS_LABELS[r.status]} tone={TX_STATUS_TONE[r.status]} />
            <TxDue r={r} />
          </>
        )
      }
      actions={actions}
    >
      {q.isLoading && (
        <LoadingRegion>
          <Skeleton className="mb-3 h-24" />
          <Skeleton className="h-40" />
        </LoadingRegion>
      )}
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} compact />}
      {r && d && (
        <>
          <DrawerSection title="الملخص">
            {r.is_overdue ? (
              <div className="mb-3">
                <TxDue r={r} />
              </div>
            ) : null}
            <Stepper steps={TX_STEPS} current={r.status} label="مسار المعاملة" />
            <div className="mt-3">
              <RecordSummary
                open={r.status !== 'completed'}
                owner={r.owner_name}
                dueDate={r.due_date}
                dueChip={r.status !== 'completed' ? <TxDue r={r} /> : null}
                nextStep={r.status === 'completed' ? null : r.next_step}
                nextParty={r.status === 'completed' ? null : partyText(r)}
                site={r.site_name}
                unit={r.org_unit_name}
              />
            </div>
          </DrawerSection>
          <DrawerSection title="البيانات الأساسية">
            <dl className="grid grid-cols-2 gap-3">
              <KeyValue label="النوع">{TX_TYPE_LABELS[r.type]}</KeyValue>
              <KeyValue label="الإدارة">{r.department_name}</KeyValue>
              <KeyValue label="الجهة ذات العلاقة">{r.related_party}</KeyValue>
              <KeyValue label="الأولوية">{PRIORITY_LABELS[r.priority]}</KeyValue>
              <KeyValue label="تاريخ الاستلام">
                <span className="num">{fmtDate(r.received_date)}</span>
              </KeyValue>
              <KeyValue label="تاريخ الإغلاق">
                <span className="num">{fmtDate(r.closed_date)}</span>
              </KeyValue>
              {r.outcome && (
                <KeyValue label="نتيجة المعالجة" className="col-span-2">
                  {r.outcome}
                </KeyValue>
              )}
              {r.notes && (
                <KeyValue label="ملاحظات" className="col-span-2">
                  {r.notes}
                </KeyValue>
              )}
            </dl>
          </DrawerSection>
          {r.type === 'meeting' && (
            <DrawerSection
              title="قرارات الاجتماع"
              actions={
                d.permissions.addDecision && (
                  <Button
                    size="sm"
                    variant="quiet"
                    icon={<Plus className="size-4" aria-hidden />}
                    onClick={() =>
                      onAction({
                        title: 'إضافة قرار',
                        confirmLabel: 'إضافة',
                        successMessage: 'تمت إضافة القرار',
                        fields: [{ name: 'text', label: 'نص القرار', type: 'textarea', required: true }],
                        submit: (v) => apiSend('POST', `/transactions/${id}/decisions`, v),
                      })
                    }
                  >
                    إضافة قرار
                  </Button>
                )
              }
            >
              {d.decisions.length === 0 && <p className="text-sm text-muted">لا توجد قرارات مسجلة.</p>}
              <ol className="flex flex-col gap-2">
                {d.decisions.map((dec, i) => (
                  <li key={dec.id} className="rounded-sm border border-border p-3">
                    <p className="text-sm">
                      <span className="num ml-1 text-muted">{i + 1}.</span>
                      {dec.text}
                    </p>
                    {dec.task_id ? (
                      <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                        حُوّل إلى مهمة:
                        <button type="button" className="ref text-primary hover:underline" onClick={() => onOpen(dec.task_id!)}>
                          {dec.task_ref}
                        </button>
                        · {dec.task_owner_name} · <span className="num">{fmtDate(dec.task_due_date)}</span> ·{' '}
                        {dec.task_status ? TX_STATUS_LABELS[dec.task_status as TxStatus] : ''}
                      </p>
                    ) : (
                      d.permissions.convertDecision && (
                        <Button
                          size="sm"
                          className="mt-2"
                          icon={<ListPlus className="size-4" aria-hidden />}
                          onClick={() =>
                            onAction({
                              title: 'تحويل القرار إلى مهمة',
                              confirmLabel: 'تحويل إلى مهمة',
                              successMessage: 'تم إنشاء المهمة وربطها بالاجتماع',
                              summary: <>القرار: {dec.text}</>,
                              fields: [
                                { name: 'subject', label: 'عنوان المهمة', type: 'text', defaultValue: dec.text },
                                { name: 'owner_id', label: 'المسؤول', type: 'user', required: true },
                                { name: 'due_date', label: 'الموعد المستهدف', type: 'date', required: true },
                                { name: 'next_step', label: 'الخطوة التالية', type: 'text', defaultValue: 'تنفيذ قرار الاجتماع' },
                              ],
                              submit: (v) => apiSend('POST', `/transactions/${id}/decisions/${dec.id}/convert`, v),
                            })
                          }
                        >
                          تحويل إلى مهمة
                        </Button>
                      )
                    )}
                  </li>
                ))}
              </ol>
            </DrawerSection>
          )}
          <DrawerSection title="السجلات المرتبطة">
            {d.linked.length === 0 ? (
              <p className="text-sm text-muted">لا توجد سجلات مرتبطة.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {d.linked.map((l) => (
                  <li key={`${l.kind}-${l.id}`} className="text-sm">
                    {l.kind === 'transaction' ? (
                      <button type="button" className="text-right text-primary hover:underline" onClick={() => onOpen(l.id)}>
                        <span className="ref">{l.ref}</span> — {l.title}
                      </button>
                    ) : (
                      <Link className="text-primary hover:underline" to={`/${l.kind === 'deliverable' ? 'deliverables' : 'observations'}?id=${l.id}`}>
                        {l.kind === 'deliverable' ? 'مخرج' : 'ملاحظة'}: <span className="ref">{l.ref}</span> — {l.title}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </DrawerSection>
          <DrawerSection title="المرفقات">
            <AttachmentList items={d.attachments} />
            {(d.permissions.reply || d.permissions.edit) && <AttachmentUpload recordType="transaction" recordId={id} invalidate={['/transactions', id]} />}
          </DrawerSection>
          <DrawerSection title="سجل الإجراءات والتدقيق">
            <Timeline audit={d.timeline} comments={d.comments} />
          </DrawerSection>
        </>
      )}
    </Drawer>
  );
}
