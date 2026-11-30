import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import type { ActiveChip } from '../components/FilterBar';
import { apiGet, csvUrl, type ListResponse } from './api';
import { useUrlParams } from './url';

/** URL keys that are UI-only and never sent to the API. */
const UI_ONLY = new Set(['id', 'open', 'view', 'new', 'receive']);

/**
 * Generic list state bound to the URL. Every filter in the URL is forwarded verbatim to the
 * API, so a dashboard drill-down link reproduces exactly the query used for the KPI count.
 */
export function useList<T>(endpoint: string, opts: { extraUiKeys?: string[]; enabled?: boolean } = {}) {
  const { params, set } = useUrlParams();
  const ui = useMemo(() => new Set([...UI_ONLY, ...(opts.extraUiKeys ?? [])]), [opts.extraUiKeys]);
  const apiParams = useMemo(() => {
    const p: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) if (!ui.has(k) && v) p[k] = v;
    if (p.tab === 'all') delete p.tab;
    return p;
  }, [params, ui]);

  const query = useQuery({
    queryKey: [endpoint, apiParams],
    queryFn: () => apiGet<ListResponse<T>>(endpoint, apiParams),
    placeholderData: keepPreviousData,
    enabled: opts.enabled ?? true,
  });

  const page = Number(params.page ?? 1) || 1;
  const setFilter = useCallback((key: string, value: string | null) => set({ [key]: value }), [set]);
  const openRecord = useCallback((id: number | string | null) => set({ id: id === null ? null : String(id), open: null }, { resetPage: false }), [set]);

  return {
    params,
    apiParams,
    query,
    page,
    pageSize: Number(params.pageSize ?? 25) || 25,
    set,
    setFilter,
    openRecord,
    selectedId: params.id || params.open ? Number(params.id ?? params.open) : null,
    exportUrl: csvUrl(endpoint, apiParams),
    tableProps: {
      page,
      pageSize: Number(params.pageSize ?? 25) || 25,
      total: query.data?.total,
      rows: query.data?.rows,
      loading: query.isFetching,
      error: query.error,
      onRetry: () => void query.refetch(),
      onPage: (p: number) => set({ page: String(p) }, { resetPage: false }),
      sort: params.sort,
      dir: (params.dir === 'desc' ? 'desc' : 'asc') as 'asc' | 'desc',
      onSort: (key: string, dir: 'asc' | 'desc') => set({ sort: key, dir }),
    },
  };
}

/** Builds removable chips for active filters with Arabic labels. */
export function buildChips(
  params: Record<string, string>,
  defs: Record<string, { label: string; values?: Record<string, string> }>,
): ActiveChip[] {
  const out: ActiveChip[] = [];
  for (const [k, d] of Object.entries(defs)) {
    const v = params[k];
    if (!v) continue;
    out.push({ key: k, label: `${d.label}: ${d.values?.[v] ?? v}` });
  }
  return out;
}

export const KPI_LABELS: Record<string, string> = {
  open: 'مفتوحة',
  completed: 'مكتملة',
  overdue: 'متأخرة',
  new: 'جديدة',
  in_progress: 'قيد الإجراء',
  awaiting: 'بانتظار رد/اعتماد',
  due_soon: 'قريبة من الاستحقاق',
  fp_tasks: 'مهام بانتظار الطرف الأول',
  fp_decisions: 'قرارات بانتظار الطرف الأول',
  fp_approvals: 'اعتمادات معلّقة',
  fp_open: 'الإجراء التالي على الطرف الأول',
  waiting_second: 'بانتظار الطرف الثاني',
  not_due: 'لم يحن موعده',
  due: 'مستحقة',
  received: 'مستلمة',
  under_review: 'قيد المراجعة',
  returned: 'معادة للاستكمال',
  awaiting_approval: 'بانتظار الاعتماد',
  approved: 'معتمدة',
  approved_on_time: 'معتمدة في موعدها',
  approved_dated: 'معتمدة ولها موعد',
  due_14: 'مستحقة خلال 14 يوماً',
  awaiting_verification: 'بانتظار التحقق',
  closed: 'مغلقة',
  reopened: 'معاد فتحها',
  today_present: 'حضور اليوم',
  today_absent: 'غياب اليوم',
  today_all: 'سجلات اليوم',
  pending_review: 'غياب بانتظار المراجعة',
  unjustified: 'غياب غير مبرر',
  vacancies: 'وظائف شاغرة',
  key_vacancies: 'وظائف رئيسية شاغرة',
  presented: 'معروضة على المخول',
  replacement_pending: 'بديل مطلوب',
};
