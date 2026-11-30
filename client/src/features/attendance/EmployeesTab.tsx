import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { ABSENCE_REVIEW_LABELS, ATT_STATUS_LABELS, EMPLOYER_LABELS, EMP_APPROVAL_LABELS, type AttStatus, type EmpApproval, type Employer } from '@shared/domain';
import type { ActionSpec } from '../../components/ActionDialog';
import { AttachmentList, AttachmentUpload, type AttachmentDto } from '../../components/Attachments';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer, DrawerSection } from '../../components/Drawer';
import { FilterBar } from '../../components/FilterBar';
import { Badge } from '../../components/StatusBadge';
import { Timeline, type AuditEntry } from '../../components/Timeline';
import { Button, ErrorState, KeyValue, LoadingRegion, Skeleton } from '../../components/ui';
import { apiGet, apiSend } from '../../lib/api';
import { daysText, fmtDate } from '../../lib/format';
import { buildChips, useList } from '../../lib/useList';
import { opts } from './shared';

interface EmpRow {
  id: number;
  code: string;
  name: string;
  position_title: string;
  position_is_key: number;
  position_is_loaded: number;
  site_name: string | null;
  employer: Employer;
  approval_status: EmpApproval;
  approval_date: string | null;
  replaces_name: string | null;
  active: number;
  removal_requested_date: string | null;
  replacement_due: string | null;
  private_docs_note?: string | null;
}

const APPROVAL_TONE = { approved: 'success', pending: 'warning', rejected: 'danger' } as const;

export function EmployeesTab({ onAction }: { onAction: (a: ActionSpec) => void }) {
  const list = useList<EmpRow>('/employees', { extraUiKeys: ['tab', 'view'] });
  const p = list.params;
  const columns: Column<EmpRow>[] = [
    {
      key: 'name',
      header: 'الموظف',
      render: (e) => (
        <div>
          <span className="font-medium">{e.name}</span>
          <span className="ref block text-xs text-muted">{e.code}</span>
        </div>
      ),
    },
    {
      key: 'pos',
      header: 'الوظيفة المعتمدة',
      render: (e) => (
        <span className="flex flex-wrap items-center gap-1">
          {e.position_title}
          {e.position_is_key ? (
            <Badge tone="info" icon={null}>
              رئيسية
            </Badge>
          ) : null}
          {e.position_is_loaded ? (
            <Badge tone="neutral" icon={null}>
              محمّلة
            </Badge>
          ) : null}
        </span>
      ),
    },
    { key: 'site', header: 'الموقع', render: (e) => e.site_name ?? 'كل المواقع' },
    { key: 'employer', header: 'الجهة', render: (e) => EMPLOYER_LABELS[e.employer] },
    {
      key: 'approval',
      header: 'حالة الاعتماد',
      render: (e) => (
        <div className="flex flex-col items-start gap-1">
          <Badge tone={APPROVAL_TONE[e.approval_status]}>{EMP_APPROVAL_LABELS[e.approval_status]}</Badge>
          {e.approval_date && <span className="num text-xs text-muted">{fmtDate(e.approval_date)}</span>}
        </div>
      ),
    },
    { key: 'replaces', header: 'بديل لـ', render: (e) => e.replaces_name ?? '—' },
    {
      key: 'removal',
      header: 'طلب الاستبعاد',
      render: (e) => (e.removal_requested_date ? <ReplacementChip e={e} /> : <span className="text-muted">—</span>),
    },
  ];
  const chips = buildChips(p, { status: { label: 'حالة الاعتماد', values: EMP_APPROVAL_LABELS }, kpi: { label: 'المؤشر', values: { replacement_pending: 'بديل مطلوب' } } });
  return (
    <>
      <FilterBar
        q={p.q ?? ''}
        onQ={(v) => list.setFilter('q', v || null)}
        placeholder="بحث بالاسم أو الرقم أو الوظيفة"
        filters={[
          { key: 'status', label: 'حالة الاعتماد', options: opts(EMP_APPROVAL_LABELS) },
          { key: 'kpi', label: 'بديل مطلوب', allLabel: 'كل الموظفين', options: [{ value: 'replacement_pending', label: 'بديل مطلوب خلال 15 يوماً' }] },
        ]}
        values={p}
        onChange={list.setFilter}
        chips={chips}
        onClearAll={() => list.set({ status: null, q: null, kpi: null })}
        total={list.query.data?.total}
      />
      <DataTable
        {...list.tableProps}
        columns={columns}
        caption="الموظفون"
        rowKey={(e) => e.id}
        rowLabel={(e) => `${e.name} — ${e.position_title}`}
        onRowClick={(e) => list.openRecord(e.id)}
        selectedKey={list.selectedId}
        card={(e) => ({
          title: e.name,
          badges: <Badge tone={APPROVAL_TONE[e.approval_status]}>{EMP_APPROVAL_LABELS[e.approval_status]}</Badge>,
          meta: (
            <>
              {e.position_title} · {e.site_name ?? 'كل المواقع'} · {EMPLOYER_LABELS[e.employer]}
            </>
          ),
        })}
      />
      {list.selectedId && <EmployeeDrawer id={list.selectedId} onClose={() => list.openRecord(null)} onAction={onAction} />}
    </>
  );
}

function ReplacementChip({ e }: { e: Pick<EmpRow, 'removal_requested_date' | 'replacement_due'> }) {
  if (!e.replacement_due) return null;
  const left = Math.round((Date.parse(e.replacement_due) - Date.parse(new Date().toISOString().slice(0, 10))) / 86_400_000);
  return left < 0 ? <Badge tone="danger">البديل متأخر {daysText(-left)}</Badge> : <Badge tone="warning">بديل خلال {daysText(left)}</Badge>;
}

interface EmpDetail {
  record: EmpRow;
  recentAttendance: { id: number; date: string; status: AttStatus; review_status: 'pending' | 'justified' | 'unjustified' | null; source: string }[];
  privateDocs: AttachmentDto[] | null;
  timeline: AuditEntry[];
  permissions: { manage: boolean; privateDocs: boolean };
}

function EmployeeDrawer({ id, onClose, onAction }: { id: number; onClose: () => void; onAction: (a: ActionSpec) => void }) {
  const q = useQuery({ queryKey: ['/employees', id], queryFn: () => apiGet<EmpDetail>(`/employees/${id}`) });
  const d = q.data;
  const e = d?.record;
  const patch = (body: Record<string, unknown>) => apiSend('PATCH', `/employees/${id}`, body);
  return (
    <Drawer
      open
      onClose={onClose}
      typeLabel="موظف — الطرف الثاني"
      reference={e?.code}
      title={e?.name ?? '…'}
      status={e && <Badge tone={APPROVAL_TONE[e.approval_status]}>{EMP_APPROVAL_LABELS[e.approval_status]}</Badge>}
      actions={
        e &&
        d?.permissions.manage &&
        e.active === 1 && (
          <>
            {e.approval_status !== 'approved' && (
              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  onAction({
                    title: 'اعتماد الموظف',
                    confirmLabel: 'اعتماد',
                    successMessage: 'تم اعتماد الموظف',
                    summary: `اعتماد ${e.name} على وظيفة «${e.position_title}». يُغلق أقدم شغور مفتوح لهذه الوظيفة.`,
                    fields: [],
                    submit: () => patch({ approval_status: 'approved' }),
                  })
                }
              >
                اعتماد الموظف
              </Button>
            )}
            {!e.removal_requested_date && (
              <Button
                size="sm"
                onClick={() =>
                  onAction({
                    title: 'تسجيل طلب استبعاد',
                    confirmLabel: 'تسجيل الطلب',
                    successMessage: 'سُجل طلب الاستبعاد — البديل مطلوب خلال 15 يوماً',
                    summary: `تسجيل طلب استبعاد ${e.name} اليوم؛ يلتزم الطرف الثاني بتقديم بديل خلال 15 يوماً.`,
                    fields: [],
                    submit: () => patch({ removal_requested: true }),
                  })
                }
              >
                طلب استبعاد
              </Button>
            )}
            <Button
              size="sm"
              variant="danger-outline"
              className="mr-auto"
              onClick={() =>
                onAction({
                  title: 'إنهاء خدمة الموظف في الموقع',
                  confirmLabel: 'تأكيد',
                  variant: 'danger',
                  successMessage: 'تم تحديث حالة الموظف وفتح شغور للوظيفة',
                  summary: `سيُعطَّل ${e.name} ويُفتح شغور لوظيفة «${e.position_title}» بتاريخ اليوم.`,
                  fields: [],
                  submit: () => patch({ active: false }),
                })
              }
            >
              إنهاء الخدمة
            </Button>
          </>
        )
      }
    >
      {q.isLoading && (
        <LoadingRegion>
          <Skeleton className="h-32" />
        </LoadingRegion>
      )}
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} compact />}
      {e && d && (
        <>
          <DrawerSection title="البيانات الوظيفية">
            <dl className="grid grid-cols-2 gap-3">
              <KeyValue label="الوظيفة المعتمدة">{e.position_title}</KeyValue>
              <KeyValue label="الموقع">{e.site_name ?? 'كل المواقع'}</KeyValue>
              <KeyValue label="الجهة">{EMPLOYER_LABELS[e.employer]}</KeyValue>
              <KeyValue label="حالة الاعتماد وتاريخه">
                {EMP_APPROVAL_LABELS[e.approval_status]} {e.approval_date && <span className="num">— {fmtDate(e.approval_date)}</span>}
              </KeyValue>
              <KeyValue label="بديل لـ">{e.replaces_name}</KeyValue>
              <KeyValue label="طلب الاستبعاد">
                {e.removal_requested_date ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="num">{fmtDate(e.removal_requested_date)}</span>
                    <ReplacementChip e={e} />
                  </span>
                ) : (
                  '—'
                )}
              </KeyValue>
            </dl>
          </DrawerSection>
          <DrawerSection title="الوثائق الخاصة">
            {d.permissions.privateDocs ? (
              <>
                <p className="mb-2 flex items-center gap-1 text-xs text-warning">
                  <Lock className="size-3.5" aria-hidden /> وثائق خاصة — الاطلاع مقيّد بإذن صريح ويُسجَّل في سجل التدقيق
                </p>
                {e.private_docs_note && <p className="mb-2 text-sm">{e.private_docs_note}</p>}
                <AttachmentList items={d.privateDocs ?? []} />
                {d.permissions.manage && <AttachmentUpload recordType="employee" recordId={id} invalidate={['/employees', id]} label="إرفاق وثيقة خاصة" />}
              </>
            ) : (
              <p className="flex items-center gap-2 text-sm text-muted">
                <Lock className="size-4" aria-hidden /> لا تملك إذن الاطلاع على الوثائق الخاصة للموظف.
              </p>
            )}
          </DrawerSection>
          <DrawerSection title="آخر سجلات الحضور">
            <ul className="grid grid-cols-2 gap-1 text-sm">
              {d.recentAttendance.map((a) => (
                <li key={a.id} className="flex items-center gap-2">
                  <span className="num text-muted">{fmtDate(a.date)}</span> {ATT_STATUS_LABELS[a.status]}
                  {a.review_status && <span className="text-xs text-muted">({ABSENCE_REVIEW_LABELS[a.review_status]})</span>}
                </li>
              ))}
            </ul>
          </DrawerSection>
          <DrawerSection title="سجل التدقيق">
            <Timeline audit={d.timeline} />
          </DrawerSection>
        </>
      )}
    </Drawer>
  );
}
