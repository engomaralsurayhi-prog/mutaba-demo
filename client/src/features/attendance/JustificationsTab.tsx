import { useQuery } from '@tanstack/react-query';
import { ABSENCE_REVIEW_LABELS, ATT_STATUS_LABELS, JUST_STATUS_LABELS, JUST_TYPE_LABELS, type AttStatus, type JustType } from '@shared/domain';
import type { ActionSpec } from '../../components/ActionDialog';
import { AttachmentList, AttachmentUpload, type AttachmentDto } from '../../components/Attachments';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer, DrawerSection } from '../../components/Drawer';
import { FilterBar } from '../../components/FilterBar';
import { Badge } from '../../components/StatusBadge';
import { Timeline, type AuditEntry } from '../../components/Timeline';
import { Button, ErrorState, KeyValue, LoadingRegion, Skeleton } from '../../components/ui';
import { apiGet, apiSend } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtDateTime } from '../../lib/format';
import { REVIEW_TONE } from '../../lib/tones';
import { KPI_LABELS, buildChips, useList } from '../../lib/useList';
import { opts } from './shared';

interface JustRow {
  id: number;
  employee_name: string;
  employee_code: string;
  site_name: string | null;
  type: JustType;
  from_date: string;
  to_date: string;
  description: string | null;
  status: 'pending' | 'approved' | 'rejected';
  reviewer_name: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  created_by_name: string;
  created_at: string;
}

export function JustificationsTab({ onAction }: { onAction: (a: ActionSpec) => void }) {
  const list = useList<JustRow>('/justifications', { extraUiKeys: ['tab', 'view'] });
  const p = list.params;
  const columns: Column<JustRow>[] = [
    { key: 'emp', header: 'الموظف', render: (r) => <span className="font-medium">{r.employee_name}</span> },
    { key: 'site', header: 'الموقع', render: (r) => r.site_name ?? 'كل المواقع' },
    { key: 'type', header: 'النوع', render: (r) => JUST_TYPE_LABELS[r.type] },
    {
      key: 'period',
      header: 'الفترة',
      numeric: true,
      render: (r) => (
        <>
          {fmtDate(r.from_date)}
          {r.to_date !== r.from_date && <> – {fmtDate(r.to_date)}</>}
        </>
      ),
    },
    { key: 'status', header: 'حالة المراجعة', render: (r) => <Badge tone={REVIEW_TONE[r.status] ?? 'neutral'}>{JUST_STATUS_LABELS[r.status]}</Badge> },
    { key: 'reviewer', header: 'المراجع', render: (r) => r.reviewer_name ?? '—' },
  ];
  const chips = buildChips(p, { status: { label: 'الحالة', values: JUST_STATUS_LABELS }, kpi: { label: 'المؤشر', values: KPI_LABELS } });
  return (
    <>
      <FilterBar
        q={p.q ?? ''}
        onQ={(v) => list.setFilter('q', v || null)}
        placeholder="بحث باسم الموظف"
        filters={[{ key: 'status', label: 'الحالة', options: opts(JUST_STATUS_LABELS) }]}
        values={p}
        onChange={list.setFilter}
        chips={chips}
        onClearAll={() => list.set({ status: null, q: null, kpi: null })}
        total={list.query.data?.total}
      />
      <DataTable
        {...list.tableProps}
        columns={columns}
        caption="مبررات الغياب"
        rowKey={(r) => r.id}
        rowLabel={(r) => `${r.employee_name} — ${JUST_TYPE_LABELS[r.type]}`}
        onRowClick={(r) => list.openRecord(r.id)}
        selectedKey={list.selectedId}
        card={(r) => ({
          title: r.employee_name,
          badges: <Badge tone={REVIEW_TONE[r.status] ?? 'neutral'}>{JUST_STATUS_LABELS[r.status]}</Badge>,
          meta: (
            <>
              {JUST_TYPE_LABELS[r.type]} · <span className="num">{fmtDate(r.from_date)}</span>
            </>
          ),
        })}
      />
      {list.selectedId && <JustificationDrawer id={list.selectedId} onClose={() => list.openRecord(null)} onAction={onAction} />}
    </>
  );
}

interface JustDetail {
  record: JustRow;
  covered: { id: number; date: string; status: AttStatus; review_status: 'pending' | 'justified' | 'unjustified' | null }[];
  attachments: AttachmentDto[];
  timeline: AuditEntry[];
  permissions: { review: boolean };
}

function JustificationDrawer({ id, onClose, onAction }: { id: number; onClose: () => void; onAction: (a: ActionSpec) => void }) {
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['/justifications', id], queryFn: () => apiGet<JustDetail>(`/justifications/${id}`) });
  const r = q.data?.record;
  return (
    <Drawer
      open
      onClose={onClose}
      typeLabel="مبرر غياب"
      reference={r?.employee_code}
      title={r ? `${JUST_TYPE_LABELS[r.type]} — ${r.employee_name}` : '…'}
      status={r && <Badge tone={REVIEW_TONE[r.status] ?? 'neutral'}>{JUST_STATUS_LABELS[r.status]}</Badge>}
      actions={
        r &&
        q.data?.permissions.review && (
          <>
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                onAction({
                  title: 'قبول المبرر',
                  confirmLabel: 'قبول المبرر',
                  successMessage: 'تم قبول المبرر وتصنيف أيام الغياب المشمولة كمبررة',
                  summary: `قبول مبرر ${r.employee_name} للفترة ${fmtDate(r.from_date)} – ${fmtDate(r.to_date)}.`,
                  fields: [{ name: 'note', label: 'ملاحظة', type: 'textarea' }],
                  submit: (v) => apiSend('POST', `/justifications/${id}/review`, { ...v, decision: 'approved' }),
                })
              }
            >
              قبول المبرر
            </Button>
            <Button
              size="sm"
              variant="danger-outline"
              onClick={() =>
                onAction({
                  title: 'رفض المبرر',
                  confirmLabel: 'رفض المبرر',
                  variant: 'danger',
                  successMessage: 'تم رفض المبرر وتصنيف أيام الغياب المشمولة كغياب غير مبرر',
                  summary: `رفض مبرر ${r.employee_name}؛ ستُصنَّف أيام الغياب المشمولة كغياب غير مبرر بقرارك.`,
                  fields: [{ name: 'note', label: 'سبب الرفض', type: 'textarea', required: true }],
                  submit: (v) => apiSend('POST', `/justifications/${id}/review`, { ...v, decision: 'rejected' }),
                })
              }
            >
              رفض المبرر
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
      {r && q.data && (
        <>
          <DrawerSection title="بيانات المبرر">
            <dl className="grid grid-cols-2 gap-3">
              <KeyValue label="الموظف">{r.employee_name}</KeyValue>
              <KeyValue label="الموقع">{r.site_name ?? 'كل المواقع'}</KeyValue>
              <KeyValue label="النوع">{JUST_TYPE_LABELS[r.type]}</KeyValue>
              <KeyValue label="الفترة">
                <span className="num">
                  {fmtDate(r.from_date)} – {fmtDate(r.to_date)}
                </span>
              </KeyValue>
              <KeyValue label="أُدخل بواسطة">{r.created_by_name}</KeyValue>
              <KeyValue label="المراجع">{r.reviewer_name}</KeyValue>
              <KeyValue label="تاريخ المراجعة">
                <span className="num">{fmtDateTime(r.reviewed_at)}</span>
              </KeyValue>
              {r.description && (
                <KeyValue label="الوصف" className="col-span-2">
                  {r.description}
                </KeyValue>
              )}
              {r.review_note && (
                <KeyValue label="ملاحظة المراجعة" className="col-span-2">
                  {r.review_note}
                </KeyValue>
              )}
            </dl>
          </DrawerSection>
          <DrawerSection title="أيام الحضور المشمولة">
            {q.data.covered.length === 0 ? (
              <p className="text-sm text-muted">لا توجد سجلات حضور في هذه الفترة.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {q.data.covered.map((c) => (
                  <li key={c.id} className="flex items-center gap-2">
                    <span className="num">{fmtDate(c.date)}</span> — {ATT_STATUS_LABELS[c.status]}
                    {c.review_status && <Badge tone={REVIEW_TONE[c.review_status] ?? 'neutral'}>{ABSENCE_REVIEW_LABELS[c.review_status]}</Badge>}
                  </li>
                ))}
              </ul>
            )}
          </DrawerSection>
          <DrawerSection title="المرفقات">
            <AttachmentList items={q.data.attachments} />
            {can('attendance.manage') && <AttachmentUpload recordType="justification" recordId={id} invalidate={['/justifications', id]} />}
          </DrawerSection>
          <DrawerSection title="سجل التدقيق">
            <Timeline audit={q.data.timeline} />
          </DrawerSection>
        </>
      )}
    </Drawer>
  );
}
