import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';

/** URL query state helpers — filters are always reflected in the URL (DESIGN.md §3, §4). */
export function useUrlParams() {
  const [sp, setSp] = useSearchParams();
  const params = useMemo(() => Object.fromEntries(sp.entries()) as Record<string, string>, [sp]);

  const set = useCallback(
    (patch: Record<string, string | null | undefined>, opts: { resetPage?: boolean; replace?: boolean } = {}) => {
      setSp(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null || v === undefined || v === '') next.delete(k);
            else next.set(k, v);
          }
          if (opts.resetPage !== false && !('page' in patch)) next.delete('page');
          return next;
        },
        { replace: opts.replace ?? false },
      );
    },
    [setSp],
  );

  return { params, set, searchParams: sp };
}

/** Keys that are part of the shared global filter state (top bar). */
export const GLOBAL_KEYS = ['site', 'unit', 'period'] as const;

/** Builds a link preserving the global site and unit filters. */
export function withGlobal(path: string, current: URLSearchParams, extra: Record<string, string> = {}): string {
  const sp = new URLSearchParams();
  const site = current.get('site');
  if (site) sp.set('site', site);
  const unit = current.get('unit');
  if (unit) sp.set('unit', unit);
  for (const [k, v] of Object.entries(extra)) sp.set(k, v);
  const s = sp.toString();
  return s ? `${path}?${s}` : path;
}
