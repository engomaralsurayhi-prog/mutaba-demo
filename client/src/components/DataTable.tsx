import { ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown, ChevronUp } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { recordsText } from '../lib/format';
import { Button, EmptyState, ErrorState, LoadingRegion, Skeleton, cx } from './ui';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  sortKey?: string;
  className?: string;
  /** Narrow numeric/date columns use tabular digits. */
  numeric?: boolean;
}

export interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[] | undefined;
  total: number | undefined;
  page: number;
  pageSize: number;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  onPage: (p: number) => void;
  sort?: string;
  dir?: 'asc' | 'desc';
  onSort?: (key: string, dir: 'asc' | 'desc') => void;
  onRowClick?: (row: T) => void;
  rowKey: (row: T) => string | number;
  rowLabel: (row: T) => string;
  /** Compact record-row rendering used on tablets (< 1024px). */
  card: (row: T) => { title: ReactNode; meta: ReactNode; badges: ReactNode };
  emptyAction?: ReactNode;
  emptyDescription?: ReactNode;
  caption: string;
  selectedKey?: string | number | null;
}

export function DataTable<T>(p: DataTableProps<T>) {
  const pages = Math.max(1, Math.ceil((p.total ?? 0) / p.pageSize));

  if (p.error) return <ErrorState error={p.error} onRetry={p.onRetry} />;

  if (p.loading && !p.rows) {
    return (
      <LoadingRegion>
        <div className="flex flex-col">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex h-[52px] items-center gap-4 border-b border-border px-4">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-4 flex-1" />
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-4 w-28" />
            </div>
          ))}
        </div>
      </LoadingRegion>
    );
  }

  const rows = p.rows ?? [];
  if (!rows.length) {
    // Every empty state tells the user what to do next; pages pass a specific action, otherwise point to the guide.
    return (
      <EmptyState
        description={p.emptyDescription ?? 'لا توجد سجلات تطابق عوامل التصفية الحالية. غيّر الموقع أو الفترة من الشريط العلوي، أو راجع الدليل السريع.'}
        action={
          p.emptyAction ?? (
            <Link to="/guide" className="inline-flex h-10 items-center rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-subtle">
              افتح الدليل السريع
            </Link>
          )
        }
      />
    );
  }

  return (
    <div aria-busy={p.loading || undefined}>
      {/* Desktop table */}
      <div className="hidden overflow-x-auto lg:block">
        <table className="w-full text-sm">
          <caption className="sr-only">{p.caption}</caption>
          <thead className="sticky top-0 z-[1]">
            <tr>
              {p.columns.map((c) => {
                const active = c.sortKey && p.sort === c.sortKey;
                const ariaSort = active ? (p.dir === 'desc' ? 'descending' : 'ascending') : c.sortKey ? 'none' : undefined;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={ariaSort}
                    className={cx('h-11 border-b border-border bg-surface-subtle px-3 text-right text-xs font-semibold text-muted whitespace-nowrap first:pr-4', c.className)}
                  >
                    {c.sortKey && p.onSort ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 hover:text-text"
                        onClick={() => p.onSort!(c.sortKey!, active && p.dir === 'asc' ? 'desc' : 'asc')}
                        aria-label={`${c.header} — ${active && p.dir === 'asc' ? 'ترتيب تنازلي' : 'ترتيب تصاعدي'}`}
                      >
                        {c.header}
                        {active ? (
                          p.dir === 'desc' ? (
                            <ChevronDown className="size-3.5" aria-hidden />
                          ) : (
                            <ChevronUp className="size-3.5" aria-hidden />
                          )
                        ) : (
                          <ChevronsUpDown className="size-3.5 opacity-60" aria-hidden />
                        )}
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const key = p.rowKey(r);
              return (
                <tr
                  key={key}
                  data-row-key={key}
                  tabIndex={p.onRowClick ? 0 : undefined}
                  aria-label={p.rowLabel(r)}
                  onClick={() => p.onRowClick?.(r)}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                      e.preventDefault();
                      p.onRowClick?.(r);
                    }
                  }}
                  className={cx(
                    'h-[52px] transition-colors transition-quick',
                    p.onRowClick && 'cursor-pointer hover:bg-surface-subtle',
                    p.selectedKey === key && 'bg-primary-soft',
                  )}
                >
                  {p.columns.map((c) => (
                    <td key={c.key} className={cx('border-b border-border px-3 py-2 align-middle first:pr-4', c.numeric && 'num', c.className)}>
                      {c.render(r)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Tablet: compact accessible record rows */}
      <ul className="divide-y divide-border lg:hidden" aria-label={p.caption}>
        {rows.map((r) => {
          const c = p.card(r);
          const key = p.rowKey(r);
          return (
            <li key={key}>
              <button
                type="button"
                data-row-key={key}
                onClick={() => p.onRowClick?.(r)}
                className={cx('flex min-h-11 w-full flex-col gap-2 px-4 py-3 text-right hover:bg-surface-subtle', p.selectedKey === key && 'bg-primary-soft')}
              >
                <span className="font-medium">{c.title}</span>
                <span className="flex flex-wrap items-center gap-2">{c.badges}</span>
                <span className="text-xs text-muted">{c.meta}</span>
              </button>
            </li>
          );
        })}
      </ul>

      <nav className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm" aria-label="ترقيم الصفحات">
        <span className="text-muted num">
          {recordsText(p.total ?? 0)} — صفحة {p.page} من {pages}
        </span>
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={p.page <= 1} onClick={() => p.onPage(p.page - 1)} icon={<ChevronRight className="size-4" aria-hidden />}>
            السابقة
          </Button>
          <Button size="sm" disabled={p.page >= pages} onClick={() => p.onPage(p.page + 1)}>
            التالية
            <ChevronLeft className="size-4" aria-hidden />
          </Button>
        </div>
      </nav>
    </div>
  );
}
