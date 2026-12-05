import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Bell, ChevronDown, Download, SlidersHorizontal, X } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { PERIOD_LABELS, PRIORITY_LABELS, RECORD_TYPE_LABELS, TX_STATUS_LABELS, type Period } from '@shared/domain';
import type { AlertItem, DashboardResponse, KpiGroup, KpiItem } from '@shared/types';
import { Badge } from '../../components/StatusBadge';
import { CoverageBar } from '../../components/CoverageBar';
import { KpiTile, KpiTileSkeleton } from '../../components/KpiTile';
import { Button, Card, ErrorState, LoadingRegion, PageHeader, Select, cx } from '../../components/ui';
import { apiGet, apiSend, csvUrl } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { fmtDate, fmtDateTime } from '../../lib/format';
import { useReference } from '../../lib/reference';
import { useUrlParams } from '../../lib/url';
import { ActionPanel } from './ActionPanel';
import { GuideBanner } from './GuideBanner';

export function AlertList({ alerts, compact }: { alerts: AlertItem[]; compact?: boolean }) {
  if (!alerts.length) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
        <p className="text-sm font-medium">لا توجد تنبيهات حالياً.</p>
        <p className="text-xs text-muted">تظهر هنا تلقائياً المواعيد القريبة والمتأخرة والسجلات التي تنتظر مراجعتك.</p>
        <Link to="/guide#overdue" className="text-sm font-medium text-primary hover:underline">
          كيف أتابع المتأخرات؟
        </Link>
      </div>
    );
  }
  return (
    <ul className="divide-y divide-border">
      {alerts.map((a) => (
        <li key={a.key}>
          <Link
            to={a.link}
            onClick={() => {
              if (!a.read) void apiSend('POST', '/alerts/read', { keys: [a.key] }).catch(() => undefined);
            }}
            className="flex min-h-16 items-start gap-3 px-4 py-3 hover:bg-surface-subtle"
          >
            <span className={cx('mt-1.5 size-2 shrink-0 rounded-pill', a.read ? 'bg-transparent' : 'bg-info')} aria-label={a.read ? undefined : 'غير مقروء'} />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-muted">{a.ruleLabel}</span>
                <Badge tone={a.tone}>{a.signal}</Badge>
              </span>
              <span className={cx('mt-1 block text-sm', !a.read && 'font-medium', compact && 'truncate')}>{a.title}</span>
              <span className="mt-0.5 block text-xs text-muted">
                {a.ref && <span className="ref">{a.ref}</span>} {a.site_name && <>· {a.site_name}</>} · <span className="num">{fmtDate(a.date)}</span>
              </span>
            </span>
            <ArrowLeft className="mt-1 size-4 shrink-0 text-muted" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/* ───────── «نظرة عامة»: one compact card per module ───────── */

interface ModuleDef {
  key: string;
  title: string;
  /** Main KPI group for this module. */
  group: string;
  /** Up to 3 headline KPI keys from the main group. */
  headline: string[];
  /** Detail tiles: every KPI whose drill-down opens this route (except proposed metrics). */
  path?: string;
}

const MODULES: ModuleDef[] = [
  { key: 'transactions', title: 'المعاملات والمهام', group: 'transactions', headline: ['open', 'overdue', 'completed'], path: '/transactions' },
  { key: 'deliverables', title: 'مخرجات العقد', group: 'deliverables', headline: ['due', 'overdue', 'approved'], path: '/deliverables' },
  { key: 'observations', title: 'الملاحظات الميدانية', group: 'observations', headline: ['open', 'overdue', 'awaiting_verification'], path: '/observations' },
  { key: 'attendance', title: 'الحضور والتغطية', group: 'attendance', headline: ['today_present', 'pending_review', 'vacancies'], path: '/attendance' },
  { key: 'facts', title: 'الوقائع التعاقدية', group: 'facts', headline: ['open', 'presented'], path: '/facts' },
  { key: 'performance', title: 'مؤشرات تشغيلية مقترحة', group: 'performance', headline: ['approved_on_time', 'completion', 'obs_close_time'] },
];

const HEADLINE_TONE: Record<string, string> = { danger: 'text-danger', warning: 'text-warning' };

function Headline({ k, group }: { k: KpiItem; group: string }) {
  const value = k.ratio ? k.ratio.display : k.count === null ? '—' : String(k.count);
  return (
    <Link
      to={k.link}
      aria-label={`${group}: ${k.label} — ${value}. فتح القائمة`}
      className="flex min-h-[76px] min-w-0 flex-1 flex-col justify-center rounded-md border border-transparent px-3 py-2 transition-colors transition-quick hover:border-border hover:bg-surface-subtle"
    >
      <span className={cx('num text-2xl font-bold', HEADLINE_TONE[k.tone ?? ''])}>{value}</span>
      <span className="text-sm font-medium">{k.label}</span>
    </Link>
  );
}

function ModuleCard({ m, groups, d, expanded, onToggle }: { m: ModuleDef; groups: KpiGroup[]; d: DashboardResponse; expanded: boolean; onToggle: () => void }) {
  const detailsId = useId();
  const main = groups.find((g) => g.key === m.group)!;
  const headline = m.headline.map((key) => main.kpis.find((k) => k.key === key)).filter((k): k is KpiItem => !!k).slice(0, 3);
  const tiles: KpiItem[] = m.path
    ? groups
        .filter((g) => g.key !== 'performance')
        .flatMap((g) => g.kpis)
        .filter((k) => new URL(k.link, 'http://x').pathname === m.path)
    : main.kpis;
  const showCoverage = m.key === 'attendance' && d.coverage;
  return (
    <section aria-labelledby={`m-${m.key}`} className={cx('flex flex-col rounded-md border border-border bg-surface', expanded && 'md:col-span-2')}>
      <header className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-4">
        <h3 id={`m-${m.key}`} className="text-lg font-semibold">
          {m.title}
        </h3>
        {main.note && <p className="text-xs text-muted">{main.note}</p>}
      </header>
      <div className="flex flex-wrap gap-2 px-2 py-2">
        {headline.map((k) => (
          <Headline key={k.key} k={k} group={m.title} />
        ))}
      </div>
      <div className="mt-auto border-t border-border px-4 py-2">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={onToggle}
          className="inline-flex h-10 items-center gap-1 rounded-md text-sm font-medium text-primary hover:underline"
        >
          {expanded ? 'إخفاء التفاصيل' : 'عرض التفاصيل'}
          <ChevronDown className={cx('size-4 transition-transform transition-quick', expanded && 'rotate-180')} aria-hidden />
        </button>
      </div>
      {expanded && (
        <div id={detailsId} className="flex flex-col gap-4 border-t border-border p-4">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
            {tiles.map((k) => (
              <KpiTile key={`${k.key}-${k.link}`} kpi={k} group={m.title} />
            ))}
          </div>
          {showCoverage && d.coverage && (
            <div>
              <div className="mb-3 flex items-baseline justify-between gap-2">
                <h4 className="text-base font-semibold">التغطية حسب الموقع</h4>
                <Link to={d.coverage.link} className="text-sm font-medium text-primary hover:underline">
                  عرض تفاصيل التغطية
                </Link>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {d.coverage.sites.map((c) => (
                  <Link key={c.site_id ?? 'p'} to={`/attendance?tab=coverage${c.site_id ? `&site=${c.site_id}` : ''}`} className="rounded-md border border-border bg-surface p-4 hover:border-border-strong">
                    <CoverageBar c={c} today={d.today} />
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/* ───────── secondary filters behind «تصفية» ───────── */

const FILTER_KEYS = ['recordType', 'owner', 'status', 'priority'] as const;

function DashboardFilters({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { params, set } = useUrlParams();
  const ref = useReference();
  const userName = (id: string) => ref.data?.users.find((u) => String(u.id) === id)?.name ?? id;
  const chips = [
    params.recordType && { key: 'recordType', label: `نوع السجل: ${RECORD_TYPE_LABELS[params.recordType as keyof typeof RECORD_TYPE_LABELS] ?? params.recordType}` },
    params.owner && { key: 'owner', label: `المسؤول: ${userName(params.owner)}` },
    params.status && { key: 'status', label: `الحالة: ${TX_STATUS_LABELS[params.status as keyof typeof TX_STATUS_LABELS] ?? params.status}` },
    params.priority && { key: 'priority', label: `الأولوية: ${PRIORITY_LABELS[params.priority as keyof typeof PRIORITY_LABELS] ?? params.priority}` },
  ].filter((c): c is { key: string; label: string } => !!c);

  return (
    <>
      {open && (
        <div id="dash-filters" role="group" aria-label="عوامل تصفية إضافية" className="mb-4 rounded-md border border-border bg-surface p-4 shadow-[var(--shadow-1)]">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              نوع السجل
              <Select value={params.recordType ?? ''} onChange={(e) => set({ recordType: e.target.value || null })}>
                <option value="">الكل</option>
                {Object.entries(RECORD_TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              المسؤول
              <Select value={params.owner ?? ''} onChange={(e) => set({ owner: e.target.value || null })}>
                <option value="">الكل</option>
                {ref.data?.users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              الحالة
              <Select value={params.status ?? ''} onChange={(e) => set({ status: e.target.value || null })}>
                <option value="">الكل</option>
                {Object.entries(TX_STATUS_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              الأولوية
              <Select value={params.priority ?? ''} onChange={(e) => set({ priority: e.target.value || null })}>
                <option value="">الكل</option>
                {Object.entries(PRIORITY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </label>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted">الحالة والأولوية تُطبّقان على مؤشرات المعاملات. الموقع والفترة من الشريط العلوي.</p>
            <Button size="sm" onClick={onClose}>
              تم
            </Button>
          </div>
        </div>
      )}
      {chips.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2" aria-label="عوامل التصفية النشطة">
          {chips.map((c) => (
            <span key={c.key} className="inline-flex h-8 items-center gap-1 rounded-sm border border-border bg-surface pr-2 pl-1 text-xs">
              {c.label}
              <button type="button" aria-label={`إزالة عامل التصفية: ${c.label}`} title="إزالة" onClick={() => set({ [c.key]: null })} className="rounded-sm p-1 text-muted hover:bg-surface-subtle hover:text-text">
                <X className="size-3.5" aria-hidden />
              </button>
            </span>
          ))}
          <button type="button" onClick={() => set(Object.fromEntries(FILTER_KEYS.map((k) => [k, null])))} className="text-xs font-medium text-primary hover:underline">
            مسح الكل
          </button>
        </div>
      )}
    </>
  );
}

export function DashboardPage() {
  const user = useUser();
  const { params } = useUrlParams();
  const ref = useReference();
  const period = (params.period ?? 'this_month') as Period;
  const q = {
    site: params.site,
    unit: params.unit,
    period,
    recordType: params.recordType,
    owner: params.owner,
    status: params.status,
    priority: params.priority,
  };
  const dash = useQuery({ queryKey: ['dashboard', q], queryFn: () => apiGet<DashboardResponse>('/dashboard', q) });
  const d = dash.data;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilters = FILTER_KEYS.filter((k) => params[k]).length;
  // Leaders get the executive view: overview cards start expanded.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const isExpanded = (key: string) => expanded[key] ?? user.role === 'leader';

  const modules = d ? MODULES.filter((m) => d.groups.some((g) => g.key === m.group)) : [];

  return (
    <div>
      <PageHeader
        title="لوحة المعلومات"
        context={
          d ? (
            <>
              آخر تحديث: <span className="num">{fmtDateTime(d.generatedAt)}</span> · الفترة: {PERIOD_LABELS[period]} · {params.site ? ref.data?.sites.find((s) => s.id === params.site)?.name : 'كل المواقع المصرح بها'}
            </>
          ) : (
            'جارٍ التحميل…'
          )
        }
        actions={
          <>
            <Button
              onClick={() => setFiltersOpen((o) => !o)}
              aria-expanded={filtersOpen}
              aria-controls="dash-filters"
              icon={<SlidersHorizontal className="size-4" aria-hidden />}
            >
              تصفية
              {activeFilters > 0 && <span className="num rounded-pill bg-primary px-1.5 text-xs text-white">{activeFilters}</span>}
            </Button>
            <a className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-subtle" href={csvUrl('/reports/monthly', { site: params.site, period })}>
              <Download className="size-4" aria-hidden /> تصدير CSV
            </a>
          </>
        }
      />

      <DashboardFilters open={filtersOpen} onClose={() => setFiltersOpen(false)} />
      <GuideBanner />

      <div className="flex flex-col gap-6">
        <ActionPanel site={params.site} />

        <section aria-labelledby="overview-h">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="overview-h" className="text-lg font-semibold">
              نظرة عامة
            </h2>
            <p className="text-xs text-muted">كل رقم يفتح القائمة المطابقة له بنفس العدد والتصفية.</p>
          </div>
          {dash.error && <ErrorState error={dash.error} onRetry={() => dash.refetch()} />}
          {dash.isLoading && (
            <LoadingRegion>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <KpiTileSkeleton key={i} />
                ))}
              </div>
            </LoadingRegion>
          )}
          {d && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {modules.map((m) => (
                <ModuleCard key={m.key} m={m} groups={d.groups} d={d} expanded={isExpanded(m.key)} onToggle={() => setExpanded((e) => ({ ...e, [m.key]: !isExpanded(m.key) }))} />
              ))}
            </div>
          )}
        </section>

        {d && (
          <Card
            title={
              <span className="flex items-center gap-2">
                <Bell className="size-4" aria-hidden /> آخر التنبيهات
                {d.alertsUnread > 0 && <span className="num rounded-pill bg-info-soft px-2 text-xs text-info">{d.alertsUnread} غير مقروء</span>}
              </span>
            }
            actions={
              <Link to="/reports?tab=alerts" className="text-sm font-medium text-primary hover:underline">
                عرض الكل
              </Link>
            }
          >
            <AlertList alerts={d.alerts} compact />
          </Card>
        )}
      </div>
    </div>
  );
}
