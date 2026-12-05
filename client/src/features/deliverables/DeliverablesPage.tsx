import { useQuery } from '@tanstack/react-query';
import { BadgeCheck, Download, Inbox, MessageSquareReply, Play, Plus, Send, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { DL_STAGE_LABELS, DL_TYPE_LABELS, PERIODICITY_LABELS, type DlStage } from '@shared/domain';
import { ActionDialog, type ActionSpec } from '../../components/ActionDialog';
import { AttachmentList, AttachmentUpload, type AttachmentDto } from '../../components/Attachments';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer, DrawerSection } from '../../components/Drawer';
import { FilterBar } from '../../components/FilterBar';
import { RecordSummary } from '../../components/RecordSummary';
import { Badge, DueChip, StatusBadge } from '../../components/StatusBadge';
import { Stepper, type Step } from '../../components/Stepper';
import { Timeline, type AuditEntry, type CommentEntry } from '../../components/Timeline';
import { Button, Card, ErrorState, KeyValue, LoadingRegion, PageHeader, Skeleton, Tabs } from '../../components/ui';
import { apiGet, apiSend } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtDateTime, todayIso } from '../../lib/format';
import { unitField, useReference } from '../../lib/reference';
import { DL_STAGE_TONE } from '../../lib/tones';
import { KPI_LABELS, buildChips, useList } from '../../lib/useList';

export interface DlRow {
  id: number;
  ref: string;
  name: string;
  type: string;
  periodicity: string;
  clause_ref: string | null;
  submitter_name: string | null;
  reviewer_id: number | null;
  reviewer_name: string | null;
  approver_id: number | null;
  approver_name: string | null;
  approval_due: string | null;
  submission_due: string | null;
  schedule_source: string | null;
  status: string;
  stage: DlStage;
  current_version: number;
  received_date: string | null;
  review_date: string | null;
  approved_date: string | null;
  approved_by_name: string | null;
  approval_decision: string | null;
  site_ids: string;
  site_names: string;
  org_unit_name: string | null;
  is_overdue: number;
  overdue_kind: 'submission' | 'approval' | null;
  overdue_days: number | null;
  days_left: number | null;
  next_step: string;
  next_party_name: string;
}

interface Version {
  id: number;
  version: number;
  received_date: string;
  received_by_name: string | null;
  review_transaction_id: number | null;
  review_transaction_ref: string | null;
  review_outcome: 'returned' | 'accepted' | null;
  review_notes: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  second_party_reply: string | null;
  attachments: AttachmentDto[];
}

interface DlDetail {
  record: DlRow;
  versions: Version[];
  attachments: AttachmentDto[];
  reviewTransactions: { id: number; ref: string; subject: string; status: string; owner_name: string | null }[];
  facts: { id: number; ref: string; clause: string; status: string }[];
  comments: CommentEntry[];
  timeline: AuditEntry[];
  permissions: Record<'receive' | 'startReview' | 'returnForCompletion' | 'forwardForApproval' | 'approve' | 'recordReply' | 'edit', boolean>;
}

const TABS = [
  { key: 'all', label: 'الكل' },
  { key: 'not_due', label: 'لم يحن موعده' },
  { key: 'due', label: 'مستحقة' },
  { key: 'received', label: 'مستلمة' },
  { key: 'under_review', label: 'قيد المراجعة' },
  { key: 'returned', label: 'معادة للاستكمال' },
  { key: 'awaiting_approval', label: 'بانتظار الاعتماد' },
  { key: 'approved', label: 'معتمدة' },
];

const opts = (m: Record<string, string>) => Object.entries(m).map(([value, label]) => ({ value, label }));

export function DlDue({ r }: { r: DlRow }) {
  const pre = r.stage === 'not_due' || r.stage === 'due';
  return (
    <DueChip
      dueDate={pre ? r.submission_due : r.approval_due}
      isOverdue={r.is_overdue}
      overdueDays={r.overdue_days}
      daysLeft={r.days_left}
      closed={r.stage === 'approved'}
      closedLabel="معتمد"
      closedDate={r.approved_date}
      waitingOn={r.stage === 'awaiting_approval' ? 'الطرف الأول — المعتمد' : r.stage === 'returned' ? 'الطرف الثاني' : null}
    />
  );
}

export function DeliverablesPage() {
  const list = useList<DlRow>('/deliverables');
  const ref = useReference();
  const { can, user } = useAuth();
  const [action, setAction] = useState<ActionSpec | null>(null);
  const p = list.params;

  const columns: Column<DlRow>[] = [
    {
      key: 'name',
      header: 'اسم المخرج',
      sortKey: 'name',
      render: (r) => (
        <div>
          <span className="font-medium">{r.name}</span>
          <span className="ref block text-xs text-muted">{r.ref}</span>
        </div>
      ),
    },
    { key: 'sites', header: 'المواقع', render: (r) => r.site_names },
    {
      key: 'sub',
      header: 'موعد التقديم',
      sortKey: 'submission_due',
      numeric: true,
      render: (r) => (r.submission_due ? fmtDate(r.submission_due) : <span className="text-muted">غير محدد</span>),
    },
    { key: 'appr', header: 'موعد الاعتماد', sortKey: 'approval_due', numeric: true, render: (r) => (r.approval_due ? fmtDate(r.approval_due) : <span className="text-muted">غير محدد</span>) },
    {
      key: 'status',
      header: 'الحالة',
      sortKey: 'status',
      render: (r) => (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge label={DL_STAGE_LABELS[r.stage]} tone={DL_STAGE_TONE[r.stage]} />
          <DlDue r={r} />
        </div>
      ),
    },
    { key: 'ver', header: 'الإصدار', sortKey: 'current_version', numeric: true, render: (r) => (r.current_version ? `v${r.current_version}` : '—') },
    { key: 'reviewer', header: 'المراجع', render: (r) => r.reviewer_name ?? '—' },
    { key: 'approver', header: 'المعتمد', render: (r) => r.approver_name ?? '—' },
  ];

  const chips = buildChips(p, {
    kpi: { label: 'المؤشر', values: KPI_LABELS },
    type: { label: 'النوع', values: DL_TYPE_LABELS },
    owner: { label: 'المراجع/المعتمد', values: Object.fromEntries((ref.data?.users ?? []).map((u) => [String(u.id), u.name])) },
    overdue: { label: 'متأخرة', values: { '1': 'نعم' } },
  });

  const canCreate = can('records.create') && user?.role !== 'executor';
  const openCreate = () =>
    setAction({
      title: 'مخرج جديد',
      confirmLabel: 'إنشاء',
      successMessage: 'تم إنشاء المخرج',
      summary: 'موعد التقديم يُحسب تلقائياً: موعد الاعتماد − 14 يوماً (حسب العقد). اترك موعد الاعتماد فارغاً إن لم يُحدد في البرنامج الزمني المعتمد.',
      fields: [
        { name: 'name', label: 'اسم المخرج', type: 'text', required: true },
        { name: 'type', label: 'النوع', type: 'select', required: true, options: opts(DL_TYPE_LABELS) },
        { name: 'periodicity', label: 'الدورية', type: 'select', required: true, options: opts(PERIODICITY_LABELS), defaultValue: 'once' },
        { name: 'clause_ref', label: 'مرجع بند العقد (نص البند)', type: 'textarea' },
        { name: 'sites', label: 'المواقع المعنية', type: 'multisite', required: true },
        unitField(ref.data, user, p.unit),
        { name: 'submitter_name', label: 'مسؤول التقديم (الطرف الثاني)', type: 'text' },
        { name: 'reviewer_id', label: 'المراجع (الطرف الأول)', type: 'user', required: true, roles: ['supervisor', 'approver'] },
        { name: 'approver_id', label: 'المعتمد (الطرف الأول)', type: 'user', required: true, roles: ['approver'] },
        { name: 'approval_due', label: 'موعد الاعتماد', type: 'date' },
        { name: 'schedule_source', label: 'مصدر الموعد', type: 'text', defaultValue: 'البرنامج الزمني المعتمد' },
      ],
      submit: async (v) => {
        const d = await apiSend<DlRow>('POST', '/deliverables', v);
        list.openRecord(d.id);
      },
    });

  return (
    <div>
      <PageHeader
        title="مخرجات العقد"
        context="مخرجات العقد من التقديم حتى الاعتماد. موعد التقديم = موعد الاعتماد − 14 يوماً."
        actions={
          <>
            <a href={list.exportUrl} className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-subtle">
              <Download className="size-4" aria-hidden /> تصدير CSV
            </a>
            {canCreate && (
              <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={openCreate}>
                مخرج جديد
              </Button>
            )}
          </>
        }
      />
      {p.receive === '1' && can('deliverable.review') && (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-info/30 bg-info-soft px-4 py-3 text-sm text-info">
          <Inbox className="size-5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">لاستلام مخرج: اختره من القائمة أدناه ثم اضغط «استلام المخرج» في نافذة التفاصيل. تُنشأ معاملة مراجعة للمراجع تلقائياً.</span>
          <Button size="sm" onClick={() => list.set({ receive: null }, { resetPage: false })}>
            إخفاء
          </Button>
        </div>
      )}
      <Card>
        <div className="px-4 pt-2">
          <Tabs label="مراحل المخرجات" tabs={TABS} value={p.tab ?? 'all'} onChange={(v) => list.set({ tab: v === 'all' ? null : v })} />
        </div>
        <FilterBar
          q={p.q ?? ''}
          onQ={(v) => list.setFilter('q', v || null)}
          placeholder="بحث باسم المخرج أو البند"
          filters={[
            { key: 'type', label: 'النوع', options: opts(DL_TYPE_LABELS) },
            { key: 'owner', label: 'المراجع/المعتمد', options: (ref.data?.users ?? []).filter((u) => u.role === 'supervisor' || u.role === 'approver').map((u) => ({ value: String(u.id), label: u.name })) },
          ]}
          values={p}
          onChange={list.setFilter}
          chips={chips}
          onClearAll={() => list.set({ kpi: null, type: null, owner: null, overdue: null, q: null })}
          total={list.query.data?.total}
        />
        <DataTable
          {...list.tableProps}
          columns={columns}
          caption="قائمة المخرجات"
          rowKey={(r) => r.id}
          rowLabel={(r) => `${r.ref} — ${r.name}`}
          onRowClick={(r) => list.openRecord(r.id)}
          selectedKey={list.selectedId}
          emptyDescription={
            chips.length
              ? 'لا توجد مخرجات تطابق عوامل التصفية الحالية. امسح الفلاتر لعرض الكل.'
              : p.tab && p.tab !== 'all'
                ? 'لا توجد مخرجات في هذه المرحلة حالياً. اعرض كل المخرجات لمتابعة المراحل الأخرى.'
                : 'لا توجد مخرجات مسجلة بعد. أضف مخرجات العقد من البرنامج الزمني المعتمد.'
          }
          emptyAction={
            chips.length ? (
              <Button onClick={() => list.set({ kpi: null, type: null, owner: null, overdue: null, q: null })}>مسح الفلاتر</Button>
            ) : p.tab && p.tab !== 'all' ? (
              <Button onClick={() => list.set({ tab: null })}>عرض كل المخرجات</Button>
            ) : canCreate ? (
              <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={openCreate}>
                مخرج جديد
              </Button>
            ) : undefined
          }
          card={(r) => ({
            title: r.name,
            badges: (
              <>
                <StatusBadge label={DL_STAGE_LABELS[r.stage]} tone={DL_STAGE_TONE[r.stage]} />
                <DlDue r={r} />
              </>
            ),
            meta: (
              <>
                {r.site_names} · التقديم <span className="num">{fmtDate(r.submission_due)}</span> · الاعتماد <span className="num">{fmtDate(r.approval_due)}</span> · {r.next_step}
              </>
            ),
          })}
        />
      </Card>
      {list.selectedId && <DeliverableDrawer id={list.selectedId} onClose={() => list.openRecord(null)} onAction={setAction} />}
      <ActionDialog spec={action} onClose={() => setAction(null)} />
    </div>
  );
}

function steps(r: DlRow, versions: Version[]): Step[] {
  const v = versions[0];
  const base: Step[] = [
    { key: 'not_due', label: DL_STAGE_LABELS.not_due },
    { key: 'due', label: DL_STAGE_LABELS.due, date: r.submission_due },
    { key: 'received', label: DL_STAGE_LABELS.received, date: r.received_date, actor: v?.received_by_name },
    { key: 'under_review', label: DL_STAGE_LABELS.under_review, date: r.review_date },
  ];
  if (r.stage === 'returned') base.push({ key: 'returned', label: DL_STAGE_LABELS.returned, date: v?.reviewed_at, actor: v?.reviewed_by_name });
  base.push({ key: 'awaiting_approval', label: DL_STAGE_LABELS.awaiting_approval, actor: r.approver_name });
  base.push({ key: 'approved', label: DL_STAGE_LABELS.approved, date: r.approved_date, actor: r.approved_by_name });
  return base;
}

function DeliverableDrawer({ id, onClose, onAction }: { id: number; onClose: () => void; onAction: (a: ActionSpec) => void }) {
  const q = useQuery({ queryKey: ['/deliverables', id], queryFn: () => apiGet<DlDetail>(`/deliverables/${id}`) });
  const d = q.data;
  const r = d?.record;
  const act = (name: string, body: Record<string, unknown>) => apiSend('POST', `/deliverables/${id}/actions/${name}`, body);
  const pre = r && (r.stage === 'not_due' || r.stage === 'due');

  const actions = r && d && (
    <>
      {d.permissions.receive && (
        <Button
          size="sm"
          variant="primary"
          icon={<Inbox className="size-4" aria-hidden />}
          onClick={() =>
            onAction({
              title: r.status === 'returned' ? 'استلام إعادة التقديم' : 'استلام المخرج',
              confirmLabel: 'استلام المخرج',
              successMessage: `تم الاستلام وإنشاء معاملة مراجعة داخلية مسندة إلى ${r.reviewer_name ?? 'المراجع'}`,
              summary: (
                <>
                  سيُسجَّل الإصدار <span className="num">v{r.current_version + 1}</span> من «{r.name}»، وتُنشأ تلقائياً معاملة مراجعة داخلية مسندة إلى المراجع ({r.reviewer_name ?? 'غير محدد'}).
                </>
              ),
              fields: [
                { name: 'received_date', label: 'تاريخ التقديم الفعلي', type: 'date', required: true, defaultValue: todayIso() },
                { name: 'note', label: 'ملاحظة الاستلام', type: 'textarea' },
              ],
              submit: (v) => act('receive', v),
            })
          }
        >
          {r.status === 'returned' ? 'استلام إعادة التقديم' : 'استلام المخرج'}
        </Button>
      )}
      {d.permissions.startReview && (
        <Button size="sm" icon={<Play className="size-4 flip-rtl" aria-hidden />} onClick={() => onAction({ title: 'بدء المراجعة', confirmLabel: 'بدء المراجعة', successMessage: 'بدأت المراجعة', fields: [], summary: `بدء مراجعة الإصدار v${r.current_version} من «${r.name}».`, submit: () => act('start_review', {}) })}>
          بدء المراجعة
        </Button>
      )}
      {d.permissions.forwardForApproval && (
        <Button
          size="sm"
          icon={<Send className="size-4 flip-rtl" aria-hidden />}
          onClick={() =>
            onAction({
              title: 'رفع للاعتماد',
              confirmLabel: 'رفع للاعتماد',
              successMessage: 'رُفع المخرج للمعتمد',
              summary: `سيُرفع الإصدار v${r.current_version} من «${r.name}» إلى المعتمد (${r.approver_name ?? 'غير محدد'}).`,
              fields: [{ name: 'review_notes', label: 'خلاصة المراجعة', type: 'textarea' }],
              submit: (v) => act('forward', v),
            })
          }
        >
          رفع للاعتماد
        </Button>
      )}
      {d.permissions.returnForCompletion && (
        <Button
          size="sm"
          variant="danger-outline"
          icon={<Undo2 className="size-4" aria-hidden />}
          onClick={() =>
            onAction({
              title: 'إعادة للاستكمال',
              confirmLabel: 'إعادة للاستكمال',
              variant: 'danger',
              successMessage: 'أعيد المخرج للاستكمال',
              summary: `سيُعاد الإصدار v${r.current_version} من «${r.name}» إلى الطرف الثاني للاستكمال، ويُحفظ الإصدار وملاحظاته.`,
              fields: [{ name: 'review_notes', label: 'ملاحظات المراجعة', type: 'textarea', required: true }],
              submit: (v) => act('return', v),
            })
          }
        >
          إعادة للاستكمال
        </Button>
      )}
      {d.permissions.recordReply && (
        <Button
          size="sm"
          icon={<MessageSquareReply className="size-4 flip-rtl" aria-hidden />}
          onClick={() =>
            onAction({
              title: 'تسجيل رد الطرف الثاني',
              confirmLabel: 'حفظ الرد',
              successMessage: 'تم تسجيل رد الطرف الثاني',
              fields: [{ name: 'reply', label: `رد الطرف الثاني على الإصدار v${r.current_version}`, type: 'textarea', required: true }],
              submit: (v) => act('reply', v),
            })
          }
        >
          رد الطرف الثاني
        </Button>
      )}
      {d.permissions.approve && (
        <Button
          size="sm"
          variant="primary"
          className="mr-auto"
          icon={<BadgeCheck className="size-4" aria-hidden />}
          onClick={() =>
            onAction({
              title: 'اعتماد المخرج',
              confirmLabel: 'اعتماد المخرج',
              successMessage: 'تم اعتماد المخرج',
              summary: (
                <>
                  أنت على وشك اعتماد الإصدار <span className="num">v{r.current_version}</span> من المخرج «{r.name}» (<span className="ref">{r.ref}</span>). سيُسجَّل اسمك وتاريخ اليوم وقرارك في سجل التدقيق.
                </>
              ),
              fields: [{ name: 'decision', label: 'قرار الاعتماد وملاحظاته', type: 'textarea', required: true, defaultValue: 'اعتماد المخرج' }],
              submit: (v) => act('approve', v),
            })
          }
        >
          اعتماد المخرج
        </Button>
      )}
    </>
  );

  return (
    <Drawer
      open
      onClose={onClose}
      typeLabel="مخرج تعاقدي"
      reference={r?.ref}
      title={r?.name ?? '…'}
      status={
        r && (
          <>
            <StatusBadge label={DL_STAGE_LABELS[r.stage]} tone={DL_STAGE_TONE[r.stage]} />
            {r.current_version > 0 && <Badge tone="neutral" icon={null}>الإصدار v{r.current_version}</Badge>}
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
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <DlDue r={r} />
                <span className="text-xs text-danger">{r.overdue_kind === 'submission' ? 'لم يُقدَّم بعد موعد التقديم' : 'لم يُعتمد بعد موعد الاعتماد'}</span>
              </div>
            ) : null}
            <Stepper steps={steps(r, d.versions)} current={r.stage} label="دورة مراجعة المخرج" />
            <div className="mt-3">
              <RecordSummary
                open={r.stage !== 'approved'}
                owner={pre || r.stage === 'returned' ? r.submitter_name ?? 'الطرف الثاني' : r.stage === 'awaiting_approval' ? r.approver_name : r.reviewer_name}
                dueLabel={pre ? 'موعد التقديم' : 'موعد الاعتماد'}
                dueDate={pre ? r.submission_due : r.approval_due}
                dueChip={r.stage !== 'approved' ? <DlDue r={r} /> : null}
                nextStep={r.stage === 'approved' ? null : r.next_step}
                nextParty={r.stage === 'approved' ? null : r.next_party_name}
                site={r.site_names}
                unit={r.org_unit_name}
              />
            </div>
          </DrawerSection>
          <DrawerSection title="البيانات التعاقدية">
            <dl className="grid grid-cols-2 gap-3">
              <KeyValue label="مرجع بند العقد" className="col-span-2">
                {r.clause_ref}
              </KeyValue>
              <KeyValue label="النوع">{DL_TYPE_LABELS[r.type as keyof typeof DL_TYPE_LABELS] ?? r.type}</KeyValue>
              <KeyValue label="الدورية">{PERIODICITY_LABELS[r.periodicity as keyof typeof PERIODICITY_LABELS] ?? r.periodicity}</KeyValue>
              <KeyValue label="مسؤول التقديم (الطرف الثاني)">{r.submitter_name}</KeyValue>
              <KeyValue label="المراجع (الطرف الأول)">{r.reviewer_name}</KeyValue>
              <KeyValue label="المعتمد (الطرف الأول)">{r.approver_name}</KeyValue>
              <KeyValue label="مصدر الموعد">{r.schedule_source}</KeyValue>
              <KeyValue label="موعد التقديم">
                <span className="num">{r.submission_due ? fmtDate(r.submission_due) : 'غير محدد'}</span>
              </KeyValue>
              <KeyValue label="موعد الاعتماد">
                <span className="num">{r.approval_due ? fmtDate(r.approval_due) : 'غير محدد'}</span>
              </KeyValue>
              <KeyValue label="تاريخ التقديم الفعلي">
                <span className="num">{fmtDate(r.received_date)}</span>
              </KeyValue>
              <KeyValue label="تاريخ المراجعة">
                <span className="num">{fmtDate(r.review_date)}</span>
              </KeyValue>
              {r.approved_date && (
                <>
                  <KeyValue label="قرار الاعتماد">{r.approval_decision}</KeyValue>
                  <KeyValue label="المعتمِد وتاريخه">
                    {r.approved_by_name} · <span className="num">{fmtDate(r.approved_date)}</span>
                  </KeyValue>
                </>
              )}
            </dl>
          </DrawerSection>
          <DrawerSection title="الإصدارات وملاحظات المراجعة">
            {d.versions.length === 0 && <p className="text-sm text-muted">لم يُستلم أي إصدار بعد.</p>}
            <ol className="flex flex-col gap-3">
              {d.versions.map((v) => (
                <li key={v.id} className="rounded-md border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold num">الإصدار v{v.version}</span>
                    {v.review_outcome === 'returned' && <Badge tone="warning">أعيد للاستكمال</Badge>}
                    {v.review_outcome === 'accepted' && <Badge tone="success">قُبل في المراجعة</Badge>}
                    {!v.review_outcome && <Badge tone="info">قيد المراجعة</Badge>}
                  </div>
                  <p className="mt-1 text-xs text-muted">
                    استُلم <span className="num">{fmtDate(v.received_date)}</span> بواسطة {v.received_by_name}
                    {v.review_transaction_ref && (
                      <>
                        {' '}
                        · معاملة المراجعة{' '}
                        <Link className="ref text-primary hover:underline" to={`/transactions?id=${v.review_transaction_id}`}>
                          {v.review_transaction_ref}
                        </Link>
                      </>
                    )}
                  </p>
                  {v.review_notes && (
                    <div className="mt-2 rounded-sm bg-surface-subtle px-3 py-2 text-sm">
                      <p className="text-xs text-muted">
                        ملاحظات المراجعة — {v.reviewed_by_name} · <span className="num">{fmtDateTime(v.reviewed_at)}</span>
                      </p>
                      <p className="whitespace-pre-wrap">{v.review_notes}</p>
                    </div>
                  )}
                  {v.second_party_reply && (
                    <div className="mt-2 rounded-sm border border-border px-3 py-2 text-sm">
                      <p className="text-xs text-muted">رد الطرف الثاني</p>
                      <p className="whitespace-pre-wrap">{v.second_party_reply}</p>
                    </div>
                  )}
                  <div className="mt-2">
                    <AttachmentList items={v.attachments} />
                    {v.version === r.current_version && (d.permissions.receive || d.permissions.startReview || d.permissions.recordReply || d.permissions.forwardForApproval) && (
                      <AttachmentUpload recordType="deliverable_version" recordId={v.id} invalidate={['/deliverables', id]} label="إرفاق ملف للإصدار" />
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </DrawerSection>
          <DrawerSection title="السجلات المرتبطة">
            <ul className="flex flex-col gap-2 text-sm">
              {d.reviewTransactions.map((t) => (
                <li key={t.id}>
                  <Link to={`/transactions?id=${t.id}`} className="text-primary hover:underline">
                    معاملة مراجعة: <span className="ref">{t.ref}</span>
                  </Link>{' '}
                  <span className="text-muted">— {t.owner_name ?? 'بلا مسؤول'}</span>
                </li>
              ))}
              {d.facts.map((f) => (
                <li key={f.id}>
                  <Link to={`/facts?id=${f.id}`} className="text-primary hover:underline">
                    واقعة تعاقدية: <span className="ref">{f.ref}</span>
                  </Link>{' '}
                  <span className="text-muted">— {f.clause}</span>
                </li>
              ))}
              {!d.reviewTransactions.length && !d.facts.length && <li className="text-muted">لا توجد سجلات مرتبطة.</li>}
            </ul>
          </DrawerSection>
          <DrawerSection title="مرفقات عامة">
            <AttachmentList items={d.attachments} />
          </DrawerSection>
          <DrawerSection title="سجل الإجراءات والتدقيق">
            <Timeline audit={d.timeline} comments={d.comments} />
          </DrawerSection>
        </>
      )}
    </Drawer>
  );
}
