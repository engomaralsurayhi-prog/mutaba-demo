import { TriangleAlert } from 'lucide-react';
import type { SiteCoverageDto } from '@shared/types';
import { daysText, fmtDate } from '../lib/format';

/** Site coverage panel: approved occupied ÷ required, with vacancy details (DESIGN.md §4). */
export function CoverageBar({ c, today }: { c: SiteCoverageDto; today: string }) {
  const pct = c.percent ?? 0;
  const deficient = c.required > 0 && c.approved_occupied < c.required;
  const oldestDays = c.oldest_vacancy ? Math.round((Date.parse(today) - Date.parse(c.oldest_vacancy)) / 86_400_000) : null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">{c.site_name}</span>
        <span className="num text-sm" aria-label={`التغطية ${pct}%`}>
          {c.percent === null ? '—' : `${pct}%`}
        </span>
      </div>
      <div className="text-xs text-muted">
        التغطية: <span className="num font-medium text-text">{c.approved_occupied} / {c.required}</span> (المشغول المعتمد / المطلوب)
      </div>
      <div
        className="h-2 w-full overflow-hidden rounded-pill bg-neutral-soft"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-label={`نسبة التغطية في ${c.site_name}`}
      >
        <div className="h-full rounded-pill bg-primary" style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      {deficient ? (
        <p className="flex items-start gap-1 text-xs text-warning">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            نقص في التغطية — <span className="num">{c.vacancies}</span> {c.vacancies === 1 ? 'وظيفة شاغرة' : 'وظائف شاغرة'}
            {c.key_vacancies > 0 && <> منها {c.key_vacancies} رئيسية</>}
            {c.oldest_vacancy && (
              <>
                {' '}
                · أقدمها منذ <span className="num">{fmtDate(c.oldest_vacancy)}</span>
                {oldestDays !== null && <> ({daysText(oldestDays)})</>}
              </>
            )}
          </span>
        </p>
      ) : (
        <p className="text-xs text-success">التغطية مكتملة</p>
      )}
      {!c.counts_confirmed && <p className="text-xs text-muted">عدد افتراضي — للحسم من جدول الكميات</p>}
    </div>
  );
}
