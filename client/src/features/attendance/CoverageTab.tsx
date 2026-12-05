import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { POSITION_CATEGORY_LABELS, type PositionCategory } from '@shared/domain';
import type { SiteCoverageDto } from '@shared/types';
import { CoverageBar } from '../../components/CoverageBar';
import { DataTable, type Column } from '../../components/DataTable';
import { Badge } from '../../components/StatusBadge';
import { ErrorState, LoadingRegion, Skeleton } from '../../components/ui';
import { apiGet } from '../../lib/api';
import { daysText, fmtDate, todayIso } from '../../lib/format';
import { useList } from '../../lib/useList';
import { useUrlParams } from '../../lib/url';

interface VacancyRow {
  id: number;
  position_title: string;
  is_key: number;
  site_name: string | null;
  since_date: string;
  days_open: number;
  substitute_name: string | null;
  note: string | null;
}

function SitePanel({ c }: { c: SiteCoverageDto }) {
  return (
    <section className="rounded-md border border-border bg-surface" aria-label={`التغطية — ${c.site_name}`}>
      <div className="border-b border-border p-4">
        <CoverageBar c={c} today={todayIso()} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-subtle text-xs text-muted">
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                الوظيفة
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                الفئة
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                المعتمد / المطلوب
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                الشغور
              </th>
            </tr>
          </thead>
          <tbody>
            {c.positions.map((p) => (
              <tr key={p.id} className="border-t border-border">
                <td className="px-3 py-2">
                  <span className="font-medium">{p.title}</span>
                  <span className="mt-1 flex flex-wrap gap-1">
                    {p.is_key ? (
                      <Badge tone="info" icon={null}>
                        رئيسية
                      </Badge>
                    ) : null}
                    {p.is_loaded ? (
                      <Badge tone="neutral" icon={null}>
                        محمّلة — خارج الأعداد التعاقدية
                      </Badge>
                    ) : null}
                    {p.shift_note && <span className="text-xs text-muted">{p.shift_note}</span>}
                  </span>
                </td>
                <td className="px-3 py-2 text-xs">{POSITION_CATEGORY_LABELS[p.category as PositionCategory]}</td>
                <td className="num px-3 py-2">
                  {p.approved_occupied} / {p.required_count}
                  {!p.count_confirmed && <span className="block text-xs text-warning">عدد افتراضي — للحسم</span>}
                  {p.pending_occupied > 0 && <span className="block text-xs text-muted">{p.pending_occupied} بانتظار الاعتماد</span>}
                </td>
                <td className="px-3 py-2 text-xs">
                  {p.open_vacancies > 0 ? (
                    <>
                      <Badge tone="warning">
                        {p.open_vacancies} شاغرة منذ <span className="num">{fmtDate(p.vacancy_since)}</span>
                      </Badge>
                      {p.substitute_names && <span className="mt-1 block text-muted">البديل: {p.substitute_names}</span>}
                    </>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function CoverageTab() {
  const { params } = useUrlParams();
  const cov = useQuery({ queryKey: ['/coverage', params.site, params.unit], queryFn: () => apiGet<{ sites: SiteCoverageDto[]; project: SiteCoverageDto | null }>('/coverage', { site: params.site, unit: params.unit }) });
  const vac = useList<VacancyRow>('/vacancies', { extraUiKeys: ['tab', 'view'] });

  const columns: Column<VacancyRow>[] = [
    {
      key: 'pos',
      header: 'الوظيفة',
      render: (v) => (
        <span className="flex flex-wrap items-center gap-2">
          {v.position_title}
          {v.is_key ? (
            <Badge tone="info" icon={null}>
              رئيسية
            </Badge>
          ) : null}
        </span>
      ),
    },
    { key: 'site', header: 'الموقع', render: (v) => v.site_name ?? 'كل المواقع' },
    { key: 'since', header: 'تاريخ بدء الشغور', numeric: true, render: (v) => fmtDate(v.since_date) },
    { key: 'days', header: 'مدة الشغور', render: (v) => <Badge tone={v.days_open > 15 ? 'danger' : 'warning'}>{daysText(v.days_open)}</Badge> },
    { key: 'sub', header: 'البديل', render: (v) => v.substitute_name ?? <span className="text-muted">لم يُقدَّم</span> },
    { key: 'note', header: 'ملاحظة', render: (v) => <span className="text-xs text-muted">{v.note}</span> },
  ];

  return (
    <div className="flex flex-col gap-6 p-4">
      <p className="flex items-start gap-2 rounded-sm border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        الأعداد المطلوبة وقائمة «المناصب الرئيسية» افتراضية لحين اعتماد جدول الكميات — عدد افتراضي — للحسم. نسبة التغطية = المشغول المعتمد ÷ المطلوب، والوظائف المحمّلة لا تدخل في النسبة.
      </p>
      {cov.error && <ErrorState error={cov.error} onRetry={() => cov.refetch()} />}
      {!cov.data && !cov.error && (
        <LoadingRegion>
          <div className="grid gap-4 xl:grid-cols-3">
            <Skeleton className="h-64" />
            <Skeleton className="h-64" />
            <Skeleton className="h-64" />
          </div>
        </LoadingRegion>
      )}
      {cov.data && (
        <div className="grid gap-4 xl:grid-cols-2">
          {cov.data.sites.map((c) => (
            <SitePanel key={c.site_id} c={c} />
          ))}
          {cov.data.project && <SitePanel c={cov.data.project} />}
        </div>
      )}
      <section aria-labelledby="vac-h" className="rounded-md border border-border">
        <h2 id="vac-h" className="border-b border-border px-4 py-3 text-base font-semibold">
          الوظائف الشاغرة{vac.query.data ? <span className="num mr-2 text-sm font-normal text-muted">({vac.query.data.total})</span> : null}
        </h2>
        <DataTable
          {...vac.tableProps}
          columns={columns}
          caption="الوظائف الشاغرة"
          rowKey={(v) => v.id}
          rowLabel={(v) => `${v.position_title} — ${v.site_name ?? ''}`}
          card={(v) => ({
            title: v.position_title,
            badges: <Badge tone="warning">شاغرة منذ {fmtDate(v.since_date)}</Badge>,
            meta: <>{v.site_name ?? 'كل المواقع'} · {v.substitute_name ?? 'لا يوجد بديل'}</>,
          })}
          emptyDescription="لا توجد وظائف شاغرة ضمن النطاق والفلاتر الحالية."
        />
      </section>
    </div>
  );
}
