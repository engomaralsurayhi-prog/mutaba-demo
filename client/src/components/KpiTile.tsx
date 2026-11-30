import { Link } from 'react-router';
import type { KpiItem } from '@shared/types';
import { Skeleton, cx } from './ui';

const TONE_BAR: Record<string, string> = {
  danger: 'border-t-danger',
  warning: 'border-t-warning',
  info: 'border-t-info',
  success: 'border-t-success',
  neutral: 'border-t-border',
};

/**
 * Clickable KPI tile — the whole surface drills down to the list whose count equals the number.
 * The module name is shown once on the enclosing card, so it is only part of the accessible name here.
 */
export function KpiTile({ kpi, group }: { kpi: KpiItem; group: string }) {
  const value = kpi.ratio ? kpi.ratio.display : kpi.count === null ? '—' : String(kpi.count);
  return (
    <Link
      to={kpi.link}
      className={cx(
        'group flex min-h-[108px] flex-col gap-1 rounded-md border border-border border-t-[3px] bg-surface p-4 transition-colors transition-quick hover:border-border-strong',
        TONE_BAR[kpi.tone ?? 'neutral'],
      )}
      aria-label={`${group}: ${kpi.label} — ${value}. فتح القائمة`}
    >
      <span className="num text-2xl font-bold">{value}</span>
      <span className="text-sm font-semibold group-hover:text-primary">{kpi.label}</span>
      {(kpi.context || kpi.proposed) && (
        <span className="text-xs text-muted">
          {kpi.proposed && <span className="ml-1 rounded-sm bg-warning-soft px-1 text-warning">مقترح</span>}
          {kpi.context}
        </span>
      )}
    </Link>
  );
}

export function KpiTileSkeleton() {
  return (
    <div className="flex min-h-[108px] flex-col gap-2 rounded-md border border-border bg-surface p-4">
      <Skeleton className="h-7 w-12" />
      <Skeleton className="h-4 w-24" />
    </div>
  );
}
