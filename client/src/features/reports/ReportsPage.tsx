import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, Download, FileText } from 'lucide-react';
import { PERIOD_LABELS, type Period } from '@shared/domain';
import type { AlertItem } from '@shared/types';
import { Button, Card, ErrorState, LoadingRegion, PageHeader, Select, Skeleton, Tabs, cx } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { apiGet, apiSend, csvUrl } from '../../lib/api';
import { fmtDateTime, recordsText } from '../../lib/format';
import { useReference } from '../../lib/reference';
import { useUrlParams } from '../../lib/url';
import { AlertList } from '../dashboard/DashboardPage';

interface ReportMeta {
  key: string;
  title: string;
  periodicity: string;
  description: string;
}

interface ReportData {
  key: string;
  title: string;
  generatedAt: string;
  period: Period;
  range: { start: string; end: string } | null;
  site: string | null;
  sections: { title: string; columns: { key: string; label: string }[]; rows: Record<string, string | number | null>[]; total: number; note?: string }[];
}

export function ReportsPage() {
  const { params, set } = useUrlParams();
  const tab = params.tab === 'alerts' ? 'alerts' : 'reports';
  return (
    <div>
      <PageHeader title="التقارير والتنبيهات" context="تقارير جاهزة للتصدير، وتنبيهات المواعيد والمراجعات داخل المنصة." />
      <Card>
        <div className="px-4 pt-2">
          <Tabs
            label="التقارير والتنبيهات"
            tabs={[
              { key: 'reports', label: 'التقارير' },
              { key: 'alerts', label: 'التنبيهات' },
            ]}
            value={tab}
            onChange={(v) => set({ tab: v === 'reports' ? null : v, report: null, rule: null, state: null })}
          />
        </div>
        {tab === 'reports' ? <ReportsTab /> : <AlertsTab />}
      </Card>
    </div>
  );
}

function ReportsTab() {
  const { params, set } = useUrlParams();
  const ref = useReference();
  const catalogue = useQuery({ queryKey: ['/reports'], queryFn: () => apiGet<{ reports: ReportMeta[]; pdf: { available: boolean; note: string } }>('/reports') });
  const key = params.report ?? 'daily';
  const q = { site: params.site, unit: params.unit, period: params.period };
  const report = useQuery({ queryKey: ['/reports', key, q], queryFn: () => apiGet<ReportData>(`/reports/${key}`, q) });
  const unitName = params.unit ? ref.data?.units.find((u) => String(u.id) === params.unit)?.name : null;
  const siteLabel = (params.site ? (ref.data?.sites.find((s) => s.id === params.site)?.name ?? params.site) : 'كل المواقع المصرح بها') + (unitName ? ` · ${unitName}` : '');

  return (
    <div className="grid gap-0 lg:grid-cols-[260px_1fr]">
      <nav aria-label="قائمة التقارير" className="border-b border-border p-4 lg:border-b-0 lg:border-l">
        <ul className="flex flex-col gap-2">
          {catalogue.data?.reports.map((r) => (
            <li key={r.key}>
              <button
                type="button"
                aria-current={key === r.key ? 'page' : undefined}
                onClick={() => set({ report: r.key === 'daily' ? null : r.key })}
                className={cx('w-full rounded-md border px-3 py-2 text-right', key === r.key ? 'border-primary bg-primary-soft' : 'border-border hover:bg-surface-subtle')}
              >
                <span className="flex items-center gap-2 text-sm font-semibold">
                  <FileText className="size-4" aria-hidden /> {r.title}
                </span>
                <span className="mt-1 block text-xs text-muted">
                  {r.periodicity} — {r.description}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {catalogue.data && <p className="mt-4 rounded-sm bg-surface-subtle px-3 py-2 text-xs text-muted">{catalogue.data.pdf.note}</p>}
      </nav>
      <div className="min-w-0 p-4">
        {report.error && <ErrorState error={report.error} onRetry={() => report.refetch()} />}
        {report.isLoading && (
          <LoadingRegion>
            <Skeleton className="h-64" />
          </LoadingRegion>
        )}
        {report.data && (
          <>
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">{report.data.title}</h2>
                <p className="text-xs text-muted">
                  النطاق: {siteLabel} · الفترة: {PERIOD_LABELS[report.data.period]}
                  {report.data.range && (
                    <span className="num">
                      {' '}
                      ({report.data.range.start} – {report.data.range.end})
                    </span>
                  )}{' '}
                  · وُلّد في <span className="num">{fmtDateTime(report.data.generatedAt)}</span>
                </p>
              </div>
              <div className="flex gap-2">
                <a href={csvUrl(`/reports/${key}`, q)} className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-subtle">
                  <Download className="size-4" aria-hidden /> تصدير CSV
                </a>
                <Button disabled title="غير متاح في النسخة الأولى">
                  PDF — غير متاح
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-6">
              {report.data.sections.map((s) => (
                <section key={s.title} aria-label={s.title}>
                  <h3 className="mb-2 text-base font-semibold">
                    {s.title} <span className="num text-sm font-normal text-muted">({recordsText(s.total)})</span>
                  </h3>
                  {s.note && <p className="mb-2 text-xs text-muted">{s.note}</p>}
                  {s.rows.length === 0 ? (
                    <p className="rounded-sm border border-border px-3 py-4 text-sm text-muted">لا توجد سجلات.</p>
                  ) : (
                    <div className="max-h-96 overflow-auto rounded-sm border border-border">
                      <table className="w-full text-sm">
                        <thead className="sticky top-0 bg-surface-subtle">
                          <tr>
                            {s.columns.map((c) => (
                              <th key={c.key} scope="col" className="px-3 py-2 text-right text-xs font-semibold text-muted">
                                {c.label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {s.rows.map((r, i) => (
                            <tr key={i} className="border-t border-border">
                              {s.columns.map((c) => (
                                <td key={c.key} className="num px-3 py-2">
                                  {r[c.key] ?? '—'}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const RULES: Record<string, string> = {
  dl_due_soon: 'مخرج يقترب موعد تقديمه',
  dl_sub_overdue: 'مخرج تجاوز موعد التقديم',
  dl_received: 'مخرج مستلم بانتظار المراجعة',
  dl_awaiting_approval: 'مخرج بانتظار الاعتماد',
  tx_overdue: 'معاملة تجاوزت موعدها',
  key_vacancy: 'وظيفة رئيسية شاغرة',
  absence_pending: 'غياب بانتظار مراجعة',
  obs_verification: 'ملاحظة بانتظار التحقق',
  replacement_due: 'بديل مطلوب خلال 15 يوماً',
};

function AlertsTab() {
  const { params, set } = useUrlParams();
  const qc = useQueryClient();
  const toast = useToast();
  const q = { site: params.site, unit: params.unit, rule: params.rule, state: params.state };
  const alerts = useQuery({ queryKey: ['/alerts', q], queryFn: () => apiGet<{ total: number; unread: number; rows: AlertItem[] }>('/alerts', q) });
  const unread = alerts.data?.rows.filter((a) => !a.read) ?? [];
  const read = alerts.data?.rows.filter((a) => a.read) ?? [];
  const markAll = async () => {
    await apiSend('POST', '/alerts/read', { keys: unread.map((a) => a.key) });
    await qc.invalidateQueries();
    toast('success', 'عُلّمت التنبيهات كمقروءة');
  };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 border-b border-border p-4">
        <Select aria-label="نوع التنبيه" value={params.rule ?? ''} onChange={(e) => set({ rule: e.target.value || null })} className="w-64">
          <option value="">كل أنواع التنبيهات</option>
          {Object.entries(RULES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <Select aria-label="حالة القراءة" value={params.state ?? ''} onChange={(e) => set({ state: e.target.value || null })} className="w-44">
          <option value="">المقروء وغير المقروء</option>
          <option value="unread">غير المقروء</option>
          <option value="read">المقروء</option>
        </Select>
        <span className="num text-sm text-muted">{alerts.data ? `${alerts.data.total} تنبيه — ${alerts.data.unread} غير مقروء` : ''}</span>
        {unread.length > 0 && (
          <Button size="sm" className="mr-auto" icon={<CheckCheck className="size-4" aria-hidden />} onClick={markAll}>
            تعليم الكل كمقروء
          </Button>
        )}
      </div>
      <p className="px-4 pt-3 text-xs text-muted">التنبيهات داخل المنصة فقط في النسخة الأولى، وتُحسب من السجلات المصرح لك بها فقط.</p>
      {alerts.error && <ErrorState error={alerts.error} onRetry={() => alerts.refetch()} />}
      {alerts.isLoading && (
        <LoadingRegion>
          <Skeleton className="m-4 h-48" />
        </LoadingRegion>
      )}
      {alerts.data && (
        <>
          {params.state !== 'read' && (
            <section aria-labelledby="unread-h">
              <h2 id="unread-h" className="px-4 pt-4 pb-2 text-sm font-semibold">
                غير المقروء
              </h2>
              <AlertList alerts={unread} />
            </section>
          )}
          {params.state !== 'unread' && read.length > 0 && (
            <section aria-labelledby="read-h">
              <h2 id="read-h" className="px-4 pt-4 pb-2 text-sm font-semibold">
                المقروء
              </h2>
              <AlertList alerts={read} />
            </section>
          )}
        </>
      )}
    </div>
  );
}
