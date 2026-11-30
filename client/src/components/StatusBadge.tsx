import { CalendarDays, CheckCircle2, CircleDot, Clock, PauseCircle, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Tone } from '@shared/types';
import { daysText, fmtDate } from '../lib/format';
import { cx } from './ui';

const TONE_CLASSES: Record<Tone, string> = {
  danger: 'bg-danger-soft text-danger border-danger/40',
  warning: 'bg-warning-soft text-warning border-warning/30',
  info: 'bg-info-soft text-info border-info/30',
  success: 'bg-success-soft text-success border-success/30',
  neutral: 'bg-neutral-soft text-neutral border-neutral/25',
};

const TONE_ICON: Record<Tone, LucideIcon> = {
  danger: TriangleAlert,
  warning: Clock,
  info: PauseCircle,
  success: CheckCircle2,
  neutral: CalendarDays,
};

/** Pill badge: icon + text, never colour alone. */
export function Badge({ tone, children, icon, className }: { tone: Tone; children: ReactNode; icon?: LucideIcon | null; className?: string }) {
  const Icon = icon === undefined ? TONE_ICON[tone] : icon;
  return (
    <span className={cx('inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-pill border px-2 text-xs font-medium', TONE_CLASSES[tone], className)}>
      {Icon && <Icon className="size-3.5" aria-hidden />}
      {children}
    </span>
  );
}

/**
 * Workflow status badge (outlined capsule with a dot) — visually distinct from the
 * computed due-date chip so state and urgency are never confused.
 */
export function StatusBadge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  const color: Record<Tone, string> = {
    danger: 'text-danger',
    warning: 'text-warning',
    info: 'text-info',
    success: 'text-success',
    neutral: 'text-neutral',
  };
  return (
    <span className="inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm border border-border bg-surface px-2 text-xs font-medium text-text">
      {tone === 'success' ? <CheckCircle2 className={cx('size-3.5', color[tone])} aria-hidden /> : <CircleDot className={cx('size-3.5', color[tone])} aria-hidden />}
      {label}
    </span>
  );
}

export interface DueChipProps {
  dueDate: string | null | undefined;
  isOverdue?: number | boolean;
  overdueDays?: number | null;
  daysLeft?: number | null;
  closed?: boolean;
  closedLabel?: string;
  closedDate?: string | null;
  waitingOn?: string | null;
  notDueLabel?: string;
  dueSoonDays?: number;
}

/** Computed due-date signal (DESIGN.md §4 table). */
export function DueChip({ dueDate, isOverdue, overdueDays, daysLeft, closed, closedLabel = 'مكتملة', closedDate, waitingOn, notDueLabel = 'لم يحن موعده', dueSoonDays = 7 }: DueChipProps) {
  if (closed) {
    return (
      <Badge tone="success">
        {closedLabel}
        {closedDate ? <span className="num"> {fmtDate(closedDate)}</span> : null}
      </Badge>
    );
  }
  if (!dueDate) return <Badge tone="neutral">الموعد غير محدد</Badge>;
  if (isOverdue) return <Badge tone="danger">متأخر {daysText(overdueDays ?? 0)}</Badge>;
  if (daysLeft !== null && daysLeft !== undefined && daysLeft <= dueSoonDays) {
    return <Badge tone="warning">{daysLeft === 0 ? 'مستحق اليوم' : `متبقي ${daysText(daysLeft)}`}</Badge>;
  }
  if (waitingOn) return <Badge tone="info">بانتظار {waitingOn}</Badge>;
  return <Badge tone="neutral">{notDueLabel}</Badge>;
}

/** "Waiting on" chip shown separately when the next action belongs to another party. */
export function WaitingChip({ party }: { party: string | null | undefined }) {
  if (!party) return null;
  return <Badge tone="info">بانتظار {party}</Badge>;
}

export function IncompleteChip() {
  return (
    <Badge tone="warning" icon={TriangleAlert}>
      إعداد غير مكتمل
    </Badge>
  );
}
