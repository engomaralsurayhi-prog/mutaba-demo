import { Check } from 'lucide-react';
import { fmtDate } from '../lib/format';
import { cx } from './ui';

export interface Step {
  key: string;
  label: string;
  date?: string | null;
  actor?: string | null;
}

/**
 * Horizontal RTL workflow stepper. Overdue is never a step — it is rendered
 * as a separate badge by the caller (DESIGN.md §4).
 */
export function Stepper({ steps, current, label }: { steps: Step[]; current: string; label: string }) {
  const idx = Math.max(0, steps.findIndex((s) => s.key === current));
  return (
    <ol aria-label={label} className="flex gap-0 overflow-x-auto pb-1">
      {steps.map((s, i) => {
        const done = i < idx;
        const active = i === idx;
        return (
          <li key={s.key} aria-current={active ? 'step' : undefined} className="flex min-w-24 flex-1 flex-col items-center gap-1 text-center">
            <div className="flex w-full items-center">
              <span className={cx('h-0.5 flex-1', i === 0 ? 'bg-transparent' : done || active ? 'bg-primary' : 'bg-border')} />
              <span
                className={cx(
                  'flex size-6 shrink-0 items-center justify-center rounded-pill border-2',
                  done && 'border-primary bg-primary text-white',
                  active && 'border-primary bg-surface',
                  !done && !active && 'border-border bg-surface',
                )}
              >
                {done ? <Check className="size-3.5" aria-hidden /> : active ? <span className="size-2.5 rounded-pill bg-primary" /> : null}
              </span>
              <span className={cx('h-0.5 flex-1', i === steps.length - 1 ? 'bg-transparent' : done ? 'bg-primary' : 'bg-border')} />
            </div>
            <span className={cx('px-1 text-xs', active ? 'font-semibold text-text' : done ? 'text-text' : 'text-muted')}>
              {s.label}
              {done && <span className="sr-only"> (مكتملة)</span>}
              {active && <span className="sr-only"> (المرحلة الحالية)</span>}
            </span>
            {(s.date || s.actor) && (done || active) && (
              <span className="text-xs text-muted">
                {s.date && <span className="num">{fmtDate(s.date)}</span>}
                {s.actor && <span className="block">{s.actor}</span>}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
