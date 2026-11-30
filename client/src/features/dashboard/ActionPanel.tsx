import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ClipboardPlus, Inbox, Plus } from 'lucide-react';
import { Link } from 'react-router';
import type { MyWorkChip, MyWorkItem, MyWorkResponse } from '@shared/types';
import { DueChip, StatusBadge } from '../../components/StatusBadge';
import { ErrorState, LoadingRegion, Skeleton, cx } from '../../components/ui';
import { apiGet } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { greeting } from '../../lib/format';
import { withSite } from './links';

const CHIP_TONE: Record<string, { box: string; num: string }> = {
  danger: { box: 'border-danger/40 bg-danger-soft', num: 'text-danger' },
  warning: { box: 'border-warning/40 bg-warning-soft', num: 'text-warning' },
  info: { box: 'border-info/40 bg-info-soft', num: 'text-info' },
};

const btnPrimary =
  'inline-flex h-10 items-center gap-2 rounded-md border border-primary bg-primary px-4 text-sm font-medium text-white transition-colors transition-quick hover:bg-primary-hover';
const btnSecondary =
  'inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-medium transition-colors transition-quick hover:bg-surface-subtle';

/**
 * A chip is one link when its number comes from a single list (so the number equals that list's
 * total). When several lists contribute, the chip shows each part as its own link and count.
 */
function SummaryChip({ c }: { c: MyWorkChip }) {
  const tone = CHIP_TONE[c.tone] ?? CHIP_TONE.info!;
  const nonzero = c.parts.filter((p) => p.count > 0);
  const single = c.parts.length === 1 ? c.parts[0] : nonzero.length === 1 ? nonzero[0] : nonzero.length === 0 ? c.parts[0] : undefined;
  const body = (
    <>
      <span className="text-base font-semibold">{c.label}</span>
      <span className={cx('num text-3xl font-bold', tone.num)}>{c.count}</span>
      <span className="text-xs text-muted">{c.parts.length ? c.hint : 'لا ينطبق على دورك'}</span>
    </>
  );
  const box = cx('flex min-h-[132px] flex-col gap-1 rounded-md border p-4', tone.box);
  if (single) {
    return (
      <Link to={single.link} className={cx(box, 'transition-colors transition-quick hover:border-border-strong')} aria-label={`${c.label}: ${c.count} — ${single.label}. فتح القائمة`}>
        {body}
        {c.count > 0 && (
          <span className="mt-auto inline-flex items-center gap-1 text-sm font-medium text-primary">
            {single.label} <ArrowLeft className="size-4" aria-hidden />
          </span>
        )}
      </Link>
    );
  }
  return (
    <div className={box}>
      {body}
      <ul className="mt-auto flex flex-col gap-1">
        {nonzero.map((p) => (
          <li key={p.link}>
            <Link to={p.link} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              <span className="num">{p.count}</span> {p.label} <ArrowLeft className="size-4" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TopRow({ item }: { item: MyWorkItem }) {
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <div className="w-32 shrink-0">
        <DueChip dueDate={item.due_date} isOverdue={item.is_overdue} overdueDays={item.overdue_days} daysLeft={item.days_left} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2">
          <span className="ref text-muted">{item.ref}</span>
          <span className="truncate font-medium">{item.title}</span>
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>{item.moduleLabel}</span>·<span>{item.site_name ?? '—'}</span>·<StatusBadge label={item.status_label} />
          {item.next_step && <span>· الخطوة التالية: {item.next_step}</span>}
        </p>
      </div>
      <Link to={item.link} className={btnPrimary} aria-label={`فتح ${item.ref} — ${item.title}`}>
        فتح
      </Link>
    </li>
  );
}

export function ActionPanel({ site }: { site?: string }) {
  const user = useUser();
  const q = useQuery({ queryKey: ['my-work', site ?? ''], queryFn: () => apiGet<MyWorkResponse>('/my-work', { site }) });
  const w = q.data;

  return (
    <section aria-labelledby="mywork-h" className="rounded-md border border-border bg-surface">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div>
          <h2 id="mywork-h" className="text-xl font-semibold">
            {greeting()}، {user.name}
          </h2>
          <p className="mt-1 text-xs text-muted">
            {user.roleLabel} · النطاق: {w?.scopeText ?? '…'}
            {w?.mode === 'executive' && ' · عرض تنفيذي لكل ما في نطاقك'}
          </p>
        </div>
        {w && (w.actions.newTask || w.actions.newObservation || w.actions.receiveDeliverable) && (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="إجراءات سريعة">
            {w.actions.newTask && (
              <Link to={withSite('/transactions', site, { tab: 'task', new: '1' })} className={btnPrimary}>
                <Plus className="size-4" aria-hidden /> مهمة جديدة
              </Link>
            )}
            {w.actions.newObservation && (
              <Link to={withSite('/observations', site, { new: '1' })} className={btnSecondary}>
                <ClipboardPlus className="size-4" aria-hidden /> ملاحظة ميدانية
              </Link>
            )}
            {w.actions.receiveDeliverable && (
              <Link to={withSite('/deliverables', site, { tab: 'due', receive: '1' })} className={btnSecondary}>
                <Inbox className="size-4" aria-hidden /> استلام مخرج
              </Link>
            )}
          </div>
        )}
      </header>

      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} compact />}
      {q.isLoading && (
        <LoadingRegion>
          <div className="grid gap-4 p-5 md:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[132px]" />
            ))}
          </div>
        </LoadingRegion>
      )}

      {w && (
        <>
          <div className="grid gap-4 p-5 md:grid-cols-3">
            {w.chips.map((c) => (
              <SummaryChip key={c.key} c={c} />
            ))}
          </div>
          <div className="border-t border-border">
            <h3 className="px-5 pt-4 pb-2 text-lg font-semibold">{w.topTitle}</h3>
            {w.top.length === 0 ? (
              <div className="flex flex-col items-center gap-3 px-5 pb-6 pt-2 text-center">
                <p className="text-base font-semibold">لا شيء مطلوب منك الآن 👍</p>
                <p className="text-sm text-muted">ستظهر هنا السجلات المسندة إليك فور إسنادها، مرتبة حسب الأقرب موعداً.</p>
                <Link to={withSite('/transactions', site)} className={btnSecondary}>
                  عرض المعاملات والمهام
                </Link>
              </div>
            ) : (
              <ul className="divide-y divide-border">
                {w.top.map((i) => (
                  <TopRow key={`${i.module}-${i.id}`} item={i} />
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
