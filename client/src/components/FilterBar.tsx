import { Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { recordsText } from '../lib/format';
import { Button, Input, Select, cx } from './ui';

export interface FilterDef {
  key: string;
  label: string;
  options: { value: string; label: string }[];
  /** Label shown when nothing selected. */
  allLabel?: string;
}

export interface ActiveChip {
  key: string;
  label: string;
}

export function FilterBar({
  q,
  onQ,
  filters,
  values,
  onChange,
  chips,
  onClearAll,
  total,
  placeholder = 'بحث بالرقم أو العنوان',
  extra,
}: {
  q: string;
  onQ: (v: string) => void;
  filters: FilterDef[];
  values: Record<string, string | undefined>;
  onChange: (key: string, value: string | null) => void;
  chips: ActiveChip[];
  onClearAll: () => void;
  total: number | undefined;
  placeholder?: string;
  extra?: ReactNode;
}) {
  const [text, setText] = useState(q);
  const [open, setOpen] = useState(false);
  useEffect(() => setText(q), [q]);
  // Debounce free-text search by 250 ms.
  useEffect(() => {
    if (text === q) return;
    const t = setTimeout(() => onQ(text), 250);
    return () => clearTimeout(t);
  }, [text, q, onQ]);

  const controls = (
    <>
      <div className="relative min-w-56 flex-1 lg:max-w-80">
        <Search className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
        <Input type="search" aria-label="بحث" placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} className="pr-9" />
      </div>
      {filters.map((f) => (
        <Select
          key={f.key}
          aria-label={f.label}
          value={values[f.key] ?? ''}
          onChange={(e) => onChange(f.key, e.target.value || null)}
          className="w-full sm:w-44"
        >
          <option value="">{f.allLabel ?? `${f.label}: الكل`}</option>
          {f.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      ))}
      {extra}
    </>
  );

  return (
    <div className="flex flex-col gap-3 border-b border-border p-4">
      <div className="hidden flex-wrap items-center gap-3 lg:flex">{controls}</div>
      <div className="flex items-center justify-between gap-3 lg:hidden">
        <Button size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open} icon={<SlidersHorizontal className="size-4" aria-hidden />}>
          الفلاتر{chips.length ? <span className="num rounded-pill bg-primary px-1.5 text-xs text-white">{chips.length}</span> : null}
        </Button>
        <span className="text-sm text-muted num" aria-live="polite">
          {total === undefined ? '' : recordsText(total)}
        </span>
      </div>
      {open && <div className="flex flex-col gap-3 rounded-md border border-border bg-surface-subtle p-3 lg:hidden">{controls}</div>}
      <div className="flex flex-wrap items-center gap-2">
        {chips.map((c) => (
          <span key={c.key} className="inline-flex h-7 items-center gap-1 rounded-sm border border-border bg-surface-subtle pr-2 pl-1 text-xs">
            {c.label}
            <button type="button" aria-label={`إزالة عامل التصفية: ${c.label}`} title="إزالة" onClick={() => onChange(c.key, null)} className="rounded-sm p-0.5 text-muted hover:bg-surface hover:text-text">
              <X className="size-3.5" aria-hidden />
            </button>
          </span>
        ))}
        {chips.length > 0 && (
          <button type="button" onClick={onClearAll} className="text-xs font-medium text-primary hover:underline">
            مسح الكل
          </button>
        )}
        <span className={cx('mr-auto hidden text-sm text-muted num lg:inline')} aria-live="polite">
          {total === undefined ? '' : recordsText(total)}
        </span>
      </div>
    </div>
  );
}
