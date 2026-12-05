import { useQuery } from '@tanstack/react-query';
import { Download, Gavel, Info, Plus, Send } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { FACT_CLAUSES, FACT_STATUS_LABELS, type FactStatus } from '@shared/domain';
import { ActionDialog, type ActionSpec } from '../../components/ActionDialog';
import { AttachmentList, AttachmentUpload, type AttachmentDto } from '../../components/Attachments';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer, DrawerSection } from '../../components/Drawer';
import { FilterBar } from '../../components/FilterBar';
import { Badge, StatusBadge } from '../../components/StatusBadge';
import { Timeline, type AuditEntry } from '../../components/Timeline';
import { Button, Card, ErrorState, KeyValue, LoadingRegion, PageHeader, Skeleton, Tabs } from '../../components/ui';
import { apiGet, apiSend } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { daysText, fmtDate, fmtDateTime } from '../../lib/format';
import { unitField, useReference } from '../../lib/reference';
import { FACT_STATUS_TONE } from '../../lib/tones';
import { KPI_LABELS, buildChips, useList } from '../../lib/useList';

interface FactRow {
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
  reviewer_name: string | null;
  decision_note: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  site_names: string;
  org_unit_name: string | null;
  evidence_count: number;
}

interface FactDetail {
  record: FactRow;
  evidence: { id: number; record_type: string; record_id: number; note: string | null; ref: string | null; title: string | null; status: string | null; accessible: boolean }[];
  attachments: AttachmentDto[];
  timeline: AuditEntry[];
  permissions: Record<'edit' | 'assess' | 'present' | 'decide' | 'archive', boolean>;
  note: string;
}

const TABS = [{ key: 'all', label: 'الكل' }, ...Object.entries(FACT_STATUS_LABELS).map(([key, label]) => ({ key, label }))];
const NOTE = 'السجل للتوثيق والعرض؛ لا يحتسب غرامات ولا يصدر قرارات';

const EVIDENCE_LINK: Record<string, (id: number) => string> = {
  deliverable: (id) => `/deliverables?id=${id}`,
  observation: (id) => `/observations?id=${id}`,
  transaction: (id) => `/transactions?id=${id}`,
  attendance: (id) => `/attendance?tab=daily&id=${id}`,
  vacancy: () => `/attendance?tab=coverage`,
};
const EVIDENCE_LABEL: Record<string, string> = { deliverable: 'مخرج', observation: 'ملاحظة', transaction: 'معاملة', attendance: 'سجل حضور', vacancy: 'شغور وظيفة' };

export function FactsPage() {
  const list = useList<FactRow>('/facts');
  const { can, user } = useAuth();
  const ref = useReference();
  const [action, setAction] = useState<ActionSpec | null>(null);
  const p = list.params;

  const columns: Column<FactRow>[] = [
    { key: 'ref', header: 'مرجع الواقعة', sortKey: 'ref', render: (r) => <span className="ref">{r.ref}</span>, className: 'w-32' },
    { key: 'clause', header: 'البند المرتبط', render: (r) => <span className="line-clamp-2 text-xs">{r.clause}</span> },
    { key: 'desc', header: 'الوصف', render: (r) => <span className="line-clamp-2">{r.description}</span> },
    { key: 'start', header: 'تاريخ البدء', sortKey: 'start_date', numeric: true, render: (r) => fmtDate(r.start_date) },
    { key: 'end', header: 'تاريخ الانتهاء', sortKey: 'end_date', numeric: true, render: (r) => (r.end_date ? fmtDate(r.end_date) : <span className="text-muted">مستمرة</span>) },
    { key: 'dur', header: 'المدة', numeric: true, render: (r) => daysText(r.duration_days) },
    { key: 'status', header: 'الحالة', sortKey: 'status', render: (r) => <StatusBadge label={FACT_STATUS_LABELS[r.status]} tone={FACT_STATUS_TONE[r.status]} /> },
    { key: 'sites', header: 'المواقع', render: (r) => <span className="text-xs">{r.site_names}</span> },
    { key: 'updated', header: 'آخر تحديث', sortKey: 'updated_at', numeric: true, render: (r) => fmtDate(r.updated_at) },
  ];
  const chips = buildChips(p, { kpi: { label: 'المؤشر', values: KPI_LABELS }, clause: { label: 'البند' } });

  const openCreate = () =>
    setAction({
      title: 'تسجيل واقعة تعاقدية',
      confirmLabel: 'تسجيل الواقعة',
      successMessage: 'سُجلت الواقعة للتوثيق',
      summary: NOTE + '. لا يوجد حقل مبلغ. يمكن ربط الأدلة من سجلات المنصة بعد التسجيل.',
      fields: [
        { name: 'clause', label: 'البند المرتبط', type: 'select', required: true, options: FACT_CLAUSES.map((c) => ({ value: c, label: c })) },
        { name: 'description', label: 'الوصف', type: 'textarea', required: true },
        { name: 'start_date', label: 'تاريخ البدء', type: 'date', required: true },
        { name: 'end_date', label: 'تاريخ الانتهاء (اتركه فارغاً إن كانت مستمرة)', type: 'date' },
        { name: 'sites', label: 'المواقع', type: 'multisite', required: true },
        unitField(ref.data, user, p.unit),
        { name: 'repetition_note', label: 'ملاحظة معيار التكرار', type: 'text', hint: 'معيار التكرار غير محدد في المستند — يحتاج إلى حسم' },
      ],
      submit: async (v) => {
        const f = await apiSend<FactRow>('POST', '/facts', v);
        list.openRecord(f.id);
      },
    });

  return (
    <div>
      <PageHeader
        title="سجل الوقائع التعاقدية"
        context={
          <span className="inline-flex items-center gap-1 font-medium text-info">
            <Info className="size-4" aria-hidden /> {NOTE}
          </span>
        }
        actions={
          <>
            <a href={list.exportUrl} className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-subtle">
              <Download className="size-4" aria-hidden /> تصدير CSV
            </a>
            {can('facts.manage') && (
              <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={openCreate}>
                تسجيل واقعة
              </Button>
            )}
          </>
        }
      />
      <Card>
        <div className="px-4 pt-2">
          <Tabs label="حالات الوقائع" tabs={TABS} value={p.tab ?? 'all'} onChange={(v) => list.set({ tab: v === 'all' ? null : v })} />
        </div>
        <FilterBar
          q={p.q ?? ''}
          onQ={(v) => list.setFilter('q', v || null)}
          placeholder="بحث بالمرجع أو الوصف أو البند"
          filters={[{ key: 'clause', label: 'البند', options: FACT_CLAUSES.map((c) => ({ value: c, label: c })) }]}
          values={p}
          onChange={list.setFilter}
          chips={chips}
          onClearAll={() => list.set({ kpi: null, clause: null, q: null })}
          total={list.query.data?.total}
        />
        <DataTable
          {...list.tableProps}
          columns={columns}
          caption="سجل الوقائع التعاقدية"
          rowKey={(r) => r.id}
          rowLabel={(r) => `${r.ref} — ${r.clause}`}
          onRowClick={(r) => list.openRecord(r.id)}
          selectedKey={list.selectedId}
          emptyDescription={chips.length ? 'لا توجد وقائع تطابق عوامل التصفية الحالية. امسح الفلاتر لعرض الكل.' : 'لا توجد وقائع مسجلة. سجّل الواقعة مع روابط الأدلة من السجلات المرتبطة.'}
          emptyAction={
            chips.length ? (
              <Button onClick={() => list.set({ kpi: null, clause: null, q: null })}>مسح الفلاتر</Button>
            ) : can('facts.manage') ? (
              <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={openCreate}>
                تسجيل واقعة
              </Button>
            ) : undefined
          }
          card={(r) => ({
            title: (
              <>
                <span className="ref ml-2 text-muted">{r.ref}</span>
                {r.clause}
              </>
            ),
            badges: <StatusBadge label={FACT_STATUS_LABELS[r.status]} tone={FACT_STATUS_TONE[r.status]} />,
            meta: (
              <>
                {fmtDate(r.start_date)} · {r.end_date ? fmtDate(r.end_date) : 'مستمرة'} · {r.site_names}
              </>
            ),
          })}
        />
      </Card>
      {list.selectedId && <FactDrawer id={list.selectedId} onClose={() => list.openRecord(null)} onAction={setAction} />}
      <ActionDialog spec={action} onClose={() => setAction(null)} />
    </div>
  );
}

function FactDrawer({ id, onClose, onAction }: { id: number; onClose: () => void; onAction: (a: ActionSpec) => void }) {
  const q = useQuery({ queryKey: ['/facts', id], queryFn: () => apiGet<FactDetail>(`/facts/${id}`) });
  const d = q.data;
  const r = d?.record;
  const act = (name: string, body: Record<string, unknown>) => apiSend('POST', `/facts/${id}/actions/${name}`, body);
  return (
    <Drawer
      open
      onClose={onClose}
      typeLabel="واقعة تعاقدية"
      reference={r?.ref}
      title={r?.clause ?? '…'}
      status={r && <StatusBadge label={FACT_STATUS_LABELS[r.status]} tone={FACT_STATUS_TONE[r.status]} />}
      actions={
        r &&
        d && (
          <>
            {d.permissions.assess && (
              <Button size="sm" onClick={() => onAction({ title: 'بدء التقييم', confirmLabel: 'قيد التقييم', successMessage: 'نُقلت الواقعة إلى «قيد التقييم»', fields: [], submit: () => act('assess', {}) })}>
                بدء التقييم
              </Button>
            )}
            {d.permissions.present && (
              <Button
                size="sm"
                variant="primary"
                icon={<Send className="size-4 flip-rtl" aria-hidden />}
                onClick={() =>
                  onAction({
                    title: 'عرض على المخول',
                    confirmLabel: 'عرض على المخول',
                    successMessage: 'عُرضت الواقعة وأدلتها على المخول',
                    summary: 'العرض يحيل الأدلة إلى ممثل الطرف الأول المخول، ولا يحدد أي نتيجة. لا تحتسب المنصة أي غرامة.',
                    fields: [{ name: 'reviewer_id', label: 'المخول', type: 'user', required: true, roles: ['approver', 'leader'] }],
                    submit: (v) => act('present', v),
                  })
                }
              >
                عرض على المخول
              </Button>
            )}
            {d.permissions.decide && (
              <Button
                size="sm"
                variant="primary"
                icon={<Gavel className="size-4" aria-hidden />}
                onClick={() =>
                  onAction({
                    title: 'تسجيل قرار المخول',
                    confirmLabel: 'تسجيل القرار',
                    successMessage: 'سُجل قرار المخول وحُفظت الواقعة',
                    summary: 'يُسجَّل القرار كما يصدره المخول (نصاً)؛ المنصة لا تصدر قرارات ولا تحتسب مبالغ.',
                    fields: [{ name: 'decision_note', label: 'قرار المخول وملاحظته', type: 'textarea', required: true }],
                    submit: (v) => act('decide', v),
                  })
                }
              >
                تسجيل القرار
              </Button>
            )}
            {d.permissions.archive && (
              <Button size="sm" onClick={() => onAction({ title: 'حفظ الواقعة', confirmLabel: 'حفظ', successMessage: 'حُفظت الواقعة', summary: 'نقل الواقعة إلى «محفوظة» دون عرضها على المخول.', fields: [], submit: () => act('archive', {}) })}>
                حفظ
              </Button>
            )}
            {d.permissions.edit && !r.end_date && (
              <Button
                size="sm"
                variant="quiet"
                onClick={() =>
                  onAction({
                    title: 'تسجيل انتهاء الواقعة',
                    confirmLabel: 'حفظ',
                    successMessage: 'سُجل تاريخ الانتهاء',
                    fields: [{ name: 'end_date', label: 'تاريخ الانتهاء', type: 'date', required: true }],
                    submit: (v) => act('update', v),
                  })
                }
              >
                تسجيل الانتهاء
              </Button>
            )}
          </>
        )
      }
    >
      {q.isLoading && (
        <LoadingRegion>
          <Skeleton className="h-40" />
        </LoadingRegion>
      )}
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} compact />}
      {r && d && (
        <>
          <p className="mb-4 flex items-start gap-2 rounded-sm border border-info/30 bg-info-soft px-3 py-2 text-sm text-info">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden /> {d.note}. لا يُحتسب أي مبلغ آلياً.
          </p>
          <DrawerSection title="الواقعة">
            <dl className="grid grid-cols-2 gap-3">
              <KeyValue label="البند المرتبط" className="col-span-2">
                {r.clause}
              </KeyValue>
              <KeyValue label="الوصف" className="col-span-2">
                {r.description}
              </KeyValue>
              <KeyValue label="تاريخ البدء">
                <span className="num">{fmtDate(r.start_date)}</span>
              </KeyValue>
              <KeyValue label="تاريخ الانتهاء">{r.end_date ? <span className="num">{fmtDate(r.end_date)}</span> : 'مستمرة'}</KeyValue>
              <KeyValue label="المدة">
                {daysText(r.duration_days)}
                {r.ongoing ? ' (حتى اليوم)' : ''}
              </KeyValue>
              <KeyValue label="المواقع">{r.site_names}</KeyValue>
              <KeyValue label="الوحدة التنظيمية">{r.org_unit_name ?? '—'}</KeyValue>
              <KeyValue label="المُنشئ">{r.created_by_name}</KeyValue>
              <KeyValue label="المخول المعروضة عليه">{r.reviewer_name}</KeyValue>
              <KeyValue label="معيار التكرار" className="col-span-2">
                {r.repetition_note ?? (r.clause.includes('تكرار') ? <Badge tone="warning">يحتاج إلى حسم</Badge> : '—')}
              </KeyValue>
            </dl>
          </DrawerSection>
          <DrawerSection title="الأدلة (روابط السجلات)">
            {d.evidence.length === 0 ? (
              <p className="text-sm text-muted">واقعة مسجلة يدوياً — لا توجد سجلات مرتبطة.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {d.evidence.map((e) => (
                  <li key={e.id} className="rounded-sm border border-border px-3 py-2">
                    <span className="text-xs text-muted">{EVIDENCE_LABEL[e.record_type] ?? e.record_type}</span>
                    {e.accessible ? (
                      <Link className="block text-primary hover:underline" to={EVIDENCE_LINK[e.record_type]?.(e.record_id) ?? '#'}>
                        {e.ref && <span className="ref ml-1">{e.ref}</span>} {e.title}
                      </Link>
                    ) : (
                      <span className="block text-muted">سجل خارج نطاق صلاحيتك</span>
                    )}
                    {e.note && <span className="block text-xs text-muted">{e.note}</span>}
                  </li>
                ))}
              </ul>
            )}
          </DrawerSection>
          <DrawerSection title="قرار المخول">
            {r.decision_note ? (
              <dl className="grid grid-cols-2 gap-3">
                <KeyValue label="القرار والملاحظة" className="col-span-2">
                  {r.decision_note}
                </KeyValue>
                <KeyValue label="سجّله">{r.decided_by_name}</KeyValue>
                <KeyValue label="التاريخ">
                  <span className="num">{fmtDateTime(r.decided_at)}</span>
                </KeyValue>
              </dl>
            ) : (
              <p className="text-sm text-muted">لم يُسجَّل قرار بعد.</p>
            )}
          </DrawerSection>
          <DrawerSection title="المرفقات">
            <AttachmentList items={d.attachments} />
            {d.permissions.edit && <AttachmentUpload recordType="fact" recordId={id} invalidate={['/facts', id]} />}
          </DrawerSection>
          <DrawerSection title="سجل التدقيق">
            <Timeline audit={d.timeline} />
          </DrawerSection>
        </>
      )}
    </Drawer>
  );
}
