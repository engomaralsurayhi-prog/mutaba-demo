import { useQuery } from '@tanstack/react-query';
import { CircleCheck, CircleSlash, Clock, LogOut as LogOutIcon, ShieldQuestion } from 'lucide-react';
import { ABSENCE_REVIEW_LABELS, ATT_SOURCE_LABELS, ATT_STATUS_LABELS, JUST_STATUS_LABELS, JUST_TYPE_LABELS } from '@shared/domain';
import type { ActionSpec } from '../../components/ActionDialog';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer, DrawerSection } from '../../components/Drawer';
import { FilterBar } from '../../components/FilterBar';
import { Badge } from '../../components/StatusBadge';
import { Timeline, type AuditEntry } from '../../components/Timeline';
import { Button, ErrorState, KeyValue, LoadingRegion, Skeleton, cx } from '../../components/ui';
import { apiGet, apiSend } from '../../lib/api';
import { addDaysIso, fmtDate, fmtDateTime } from '../../lib/format';
import { ATT_STATUS_TONE, REVIEW_TONE } from '../../lib/tones';
import { KPI_LABELS, buildChips, useList } from '../../lib/useList';
import { useUrlParams } from '../../lib/url';
import { opts, type AttendanceRow } from './shared';

export function AttStatusBadge({ r }: { r: Pick<AttendanceRow, 'status' | 'review_status'> }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Badge tone={ATT_STATUS_TONE[r.status] ?? 'neutral'} icon={r.status === 'present' ? CircleCheck : r.status === 'absent' ? CircleSlash : r.status === 'late' ? Clock : LogOutIcon}>
        {ATT_STATUS_LABELS[r.status]}
      </Badge>
      {r.review_status && (
        <Badge tone={REVIEW_TONE[r.review_status] ?? 'neutral'} icon={r.review_status === 'pending' ? ShieldQuestion : undefined}>
          {ABSENCE_REVIEW_LABELS[r.review_status]}
        </Badge>
      )}
    </div>
  );
}

export function SourceText({ r }: { r: Pick<AttendanceRow, 'source' | 'import_filename' | 'entered_by_name'> }) {
  return (
    <span className="text-xs">
      {ATT_SOURCE_LABELS[r.source]}
      {r.source === 'import' && r.import_filename && <span className="block text-muted ltr">{r.import_filename}</span>}
    </span>
  );
}

export function DailyTab({ onAction }: { onAction: (a: ActionSpec) => void }) {
  const list = useList<AttendanceRow>('/attendance', { extraUiKeys: ['tab', 'view'] });
  const p = list.params;
  const view = p.view === 'grid' ? 'grid' : 'list';

  const columns: Column<AttendanceRow>[] = [
    {
      key: 'emp',
      header: 'الموظف',
      sortKey: 'employee',
      render: (r) => (
        <div>
          <span className="font-medium">{r.employee_name}</span>
          <span className="ref block text-xs text-muted">{r.employee_code}</span>
        </div>
      ),
    },
    { key: 'pos', header: 'الوظيفة', render: (r) => <span className="text-xs">{r.position_title}</span> },
    { key: 'site', header: 'الموقع', render: (r) => r.site_name ?? 'كل المواقع' },
    { key: 'date', header: 'التاريخ', sortKey: 'date', numeric: true, render: (r) => fmtDate(r.date) },
    { key: 'status', header: 'الحالة', sortKey: 'status', render: (r) => <AttStatusBadge r={r} /> },
    { key: 'in', header: 'وقت الدخول', numeric: true, render: (r) => <span className="ltr">{r.check_in ?? '—'}</span> },
    { key: 'out', header: 'وقت الخروج', numeric: true, render: (r) => <span className="ltr">{r.check_out ?? '—'}</span> },
    { key: 'source', header: 'المصدر', sortKey: 'source', render: (r) => <SourceText r={r} /> },
    { key: 'by', header: 'المُدخل', render: (r) => <span className="text-xs">{r.entered_by_name}</span> },
    {
      key: 'just',
      header: 'المبرر',
      render: (r) =>
        r.justification_type ? (
          <span className="text-xs">
            {JUST_TYPE_LABELS[r.justification_type]} — {JUST_STATUS_LABELS[r.justification_status ?? 'pending']}
          </span>
        ) : (
          <span className="text-xs text-muted">—</span>
        ),
    },
  ];

  const chips = buildChips(p, {
    kpi: { label: 'المؤشر', values: KPI_LABELS },
    status: { label: 'الحالة', values: ATT_STATUS_LABELS },
    review: { label: 'المراجعة', values: ABSENCE_REVIEW_LABELS },
    source: { label: 'المصدر', values: ATT_SOURCE_LABELS },
    date: { label: 'التاريخ' },
  });
  const clear = { kpi: null, status: null, review: null, source: null, q: null, date: null };

  return (
    <>
      <FilterBar
        q={p.q ?? ''}
        onQ={(v) => list.setFilter('q', v || null)}
        placeholder="بحث باسم الموظف أو رقمه"
        filters={[
          { key: 'status', label: 'الحالة', options: opts(ATT_STATUS_LABELS) },
          { key: 'review', label: 'المراجعة', options: opts(ABSENCE_REVIEW_LABELS) },
          { key: 'source', label: 'المصدر', options: opts(ATT_SOURCE_LABELS) },
        ]}
        values={p}
        onChange={list.setFilter}
        chips={chips}
        onClearAll={() => list.set(clear)}
        total={view === 'list' ? list.query.data?.total : undefined}
        extra={
          <div className="flex rounded-md border border-border p-0.5" role="group" aria-label="طريقة العرض">
            {(['list', 'grid'] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => list.set({ view: v === 'list' ? null : v }, { resetPage: false })}
                className={cx('h-8 rounded-sm px-3 text-sm', view === v ? 'bg-primary-soft font-medium text-primary' : 'text-muted hover:text-text')}
              >
                {v === 'list' ? 'قائمة' : 'شبكة التقويم'}
              </button>
            ))}
          </div>
        }
      />
      {view === 'grid' ? (
        <AttendanceGrid onOpen={(id) => list.openRecord(id)} />
      ) : (
        <DataTable
          {...list.tableProps}
          columns={columns}
          caption="سجل الحضور اليومي"
          rowKey={(r) => r.id}
          rowLabel={(r) => `${r.employee_name} — ${r.date} — ${ATT_STATUS_LABELS[r.status]}`}
          onRowClick={(r) => list.openRecord(r.id)}
          selectedKey={list.selectedId}
          emptyAction={chips.length ? <Button onClick={() => list.set(clear)}>مسح الفلاتر</Button> : undefined}
          card={(r) => ({
            title: `${r.employee_name} — ${fmtDate(r.date)}`,
            badges: <AttStatusBadge r={r} />,
            meta: (
              <>
                {r.site_name} · {ATT_SOURCE_LABELS[r.source]} · {r.entered_by_name}
              </>
            ),
          })}
        />
      )}
      {list.selectedId && <AttendanceDrawer id={list.selectedId} onClose={() => list.openRecord(null)} onAction={onAction} />}
    </>
  );
}

interface AttDetail {
  record: AttendanceRow;
  timeline: AuditEntry[];
  permissions: { review: boolean };
}

function AttendanceDrawer({ id, onClose, onAction }: { id: number; onClose: () => void; onAction: (a: ActionSpec) => void }) {
  const q = useQuery({ queryKey: ['/attendance', id], queryFn: () => apiGet<AttDetail>(`/attendance/${id}`) });
  const r = q.data?.record;
  return (
    <Drawer
      open
      onClose={onClose}
      typeLabel="سجل حضور"
      reference={r?.employee_code}
      title={r ? `${r.employee_name} — ${fmtDate(r.date)}` : '…'}
      status={r && <AttStatusBadge r={r} />}
      actions={
        r &&
        q.data?.permissions.review && (
          <>
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                onAction({
                  title: 'مراجعة الغياب',
                  confirmLabel: 'اعتماد كمبرر',
                  successMessage: 'تم تصنيف الغياب كمبرر معتمد',
                  summary: `قرار المخول بشأن غياب ${r.employee_name} بتاريخ ${fmtDate(r.date)}: مبرر معتمد.`,
                  fields: [{ name: 'note', label: 'ملاحظة', type: 'textarea' }],
                  submit: (v) => apiSend('POST', `/attendance/${id}/review`, { ...v, decision: 'justified' }),
                })
              }
            >
              مبرر معتمد
            </Button>
            <Button
              size="sm"
              variant="danger-outline"
              onClick={() =>
                onAction({
                  title: 'تصنيف كغياب غير مبرر',
                  confirmLabel: 'تصنيف كغياب غير مبرر',
                  variant: 'danger',
                  successMessage: 'تم تصنيف الغياب كغياب غير مبرر',
                  summary: `قرار المخول بشأن غياب ${r.employee_name} بتاريخ ${fmtDate(r.date)}: غياب غير مبرر. القرار يُسجَّل باسمك في سجل التدقيق.`,
                  fields: [{ name: 'note', label: 'سبب التصنيف', type: 'textarea', required: true }],
                  submit: (v) => apiSend('POST', `/attendance/${id}/review`, { ...v, decision: 'unjustified' }),
                })
              }
            >
              غياب غير مبرر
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
      {r && (
        <>
          <DrawerSection title="بيانات السجل">
            <dl className="grid grid-cols-2 gap-3">
              <KeyValue label="الموظف">{r.employee_name}</KeyValue>
              <KeyValue label="الوظيفة">{r.position_title}</KeyValue>
              <KeyValue label="الموقع">{r.site_name ?? 'كل المواقع'}</KeyValue>
              <KeyValue label="التاريخ">
                <span className="num">{fmtDate(r.date)}</span>
              </KeyValue>
              <KeyValue label="وقت الدخول">
                <span className="ltr num">{r.check_in ?? '—'}</span>
              </KeyValue>
              <KeyValue label="وقت الخروج">
                <span className="ltr num">{r.check_out ?? '—'}</span>
              </KeyValue>
              <KeyValue label="المصدر">
                <SourceText r={r} />
              </KeyValue>
              <KeyValue label="المُدخل">{r.entered_by_name}</KeyValue>
            </dl>
          </DrawerSection>
          {r.status === 'absent' && (
            <DrawerSection title="المبرر والمراجعة">
              <dl className="grid grid-cols-2 gap-3">
                <KeyValue label="المبرر المرفق">{r.justification_type ? `${JUST_TYPE_LABELS[r.justification_type]} — ${JUST_STATUS_LABELS[r.justification_status ?? 'pending']}` : 'لا يوجد مبرر مرفق'}</KeyValue>
                <KeyValue label="نتيجة المراجعة">{r.review_status ? ABSENCE_REVIEW_LABELS[r.review_status] : '—'}</KeyValue>
                <KeyValue label="المراجع">{r.reviewed_by_name}</KeyValue>
                <KeyValue label="تاريخ المراجعة">
                  <span className="num">{fmtDateTime(r.reviewed_at)}</span>
                </KeyValue>
                {r.review_note && (
                  <KeyValue label="ملاحظة المراجعة" className="col-span-2">
                    {r.review_note}
                  </KeyValue>
                )}
              </dl>
              {r.review_status === 'pending' && <p className="mt-3 text-xs text-muted">الغياب المسجل لا يُعد مخالفة، ولا يُصنَّف غير مبرر إلا بقرار من المخول.</p>}
            </DrawerSection>
          )}
          <DrawerSection title="سجل التدقيق">
            <Timeline audit={q.data!.timeline} />
          </DrawerSection>
        </>
      )}
    </Drawer>
  );
}

interface GridData {
  from: string;
  to: string;
  employees: { id: number; name: string; code: string; position_title: string; site_name: string | null }[];
  records: { id: number; employee_id: number; date: string; status: AttendanceRow['status']; review_status: string | null; source: string; justification_status: string | null }[];
  lastImport: { filename: string; imported_at: string; imported_by_name: string } | null;
}

const CELL: Record<string, { short: string; cls: string }> = {
  present: { short: 'ح', cls: 'bg-success-soft text-success' },
  absent: { short: 'غ', cls: 'bg-danger-soft text-danger' },
  late: { short: 'م', cls: 'bg-warning-soft text-warning' },
  early_leave: { short: 'ص', cls: 'bg-warning-soft text-warning' },
};

/** Attendance calendar grid: rows are personnel, columns are dates (DESIGN.md §4). */
function AttendanceGrid({ onOpen }: { onOpen: (id: number) => void }) {
  const { params } = useUrlParams();
  const to = params.to ?? undefined;
  const q = useQuery({ queryKey: ['/attendance/grid', params.site, params.unit, to], queryFn: () => apiGet<GridData>('/attendance/grid', { site: params.site, unit: params.unit, to }) });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data)
    return (
      <LoadingRegion>
        <Skeleton className="m-4 h-64" />
      </LoadingRegion>
    );
  const d = q.data;
  const dates: string[] = [];
  for (let x = d.from; x <= d.to; x = addDaysIso(x, 1)) dates.push(x);
  const map = new Map(d.records.map((r) => [`${r.employee_id}|${r.date}`, r]));
  return (
    <div className="p-4">
      <div className="mb-3 flex flex-wrap items-center gap-3 text-xs text-muted">
        <span>
          الفترة: <span className="num">{fmtDate(d.from)}</span> – <span className="num">{fmtDate(d.to)}</span>
        </span>
        {d.lastImport && (
          <span>
            آخر استيراد: <span className="ltr">{d.lastImport.filename}</span> · {d.lastImport.imported_by_name} · <span className="num">{fmtDateTime(d.lastImport.imported_at)}</span>
          </span>
        )}
        <span className="flex flex-wrap gap-2">
          {Object.entries(CELL).map(([k, c]) => (
            <span key={k} className="inline-flex items-center gap-1">
              <span className={cx('inline-flex size-6 items-center justify-center rounded-sm text-xs font-semibold', c.cls)}>{c.short}</span>
              {ATT_STATUS_LABELS[k as AttendanceRow['status']]}
            </span>
          ))}
          <span className="inline-flex items-center gap-1">
            <span className="inline-flex size-6 items-center justify-center rounded-sm border border-dashed border-warning text-xs">؟</span>
            غياب بانتظار المراجعة
          </span>
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="text-xs">
          <caption className="sr-only">شبكة الحضور: الصفوف للموظفين والأعمدة للتواريخ</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky right-0 z-[1] min-w-48 border-b border-border bg-surface-subtle px-2 py-2 text-right">
                الموظف
              </th>
              {dates.map((dt) => (
                <th key={dt} scope="col" className="num min-w-9 border-b border-border bg-surface-subtle px-1 py-2 text-center font-medium">
                  <span className="block">{dt.slice(8, 10)}</span>
                  <span className="block text-xs text-muted">{dt.slice(5, 7)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.employees.map((e) => (
              <tr key={e.id}>
                <th scope="row" className="sticky right-0 z-[1] border-b border-border bg-surface px-2 py-1 text-right font-normal">
                  <span className="block font-medium">{e.name}</span>
                  <span className="block text-xs text-muted">
                    {e.position_title} · {e.site_name ?? 'كل المواقع'}
                  </span>
                </th>
                {dates.map((dt) => {
                  const r = map.get(`${e.id}|${dt}`);
                  if (!r)
                    return (
                      <td key={dt} className="border-b border-border p-0.5 text-center text-disabled" aria-label="لا يوجد سجل">
                        ·
                      </td>
                    );
                  const c = CELL[r.status]!;
                  const pending = r.status === 'absent' && r.review_status === 'pending';
                  const label = `${e.name} ${fmtDate(dt)}: ${ATT_STATUS_LABELS[r.status]}${r.review_status ? ` — ${ABSENCE_REVIEW_LABELS[r.review_status as 'pending']}` : ''}`;
                  return (
                    <td key={dt} className="border-b border-border p-0.5 text-center">
                      <button
                        type="button"
                        title={label}
                        aria-label={label}
                        onClick={() => onOpen(r.id)}
                        className={cx('inline-flex size-7 items-center justify-center rounded-sm font-semibold', c.cls, pending && 'outline-1 outline-dashed outline-warning')}
                      >
                        {c.short}
                        {pending ? '؟' : ''}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
