import { ChevronDown, Download } from 'lucide-react';
import { Fragment, useState } from 'react';
import { AUDIT_ACTION_LABELS, AUDIT_ENTITY_LABELS, ROLES, ROLE_LABELS, type Role } from '@shared/domain';
import { FilterBar } from '../../components/FilterBar';
import { AuditChanges, FIELD_LABELS } from '../../components/Timeline';
import { Button, Card, EmptyState, ErrorState, Input, LoadingRegion, PageHeader, Skeleton, cx } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { TIMEZONE, fmtDateTime, recordsText } from '../../lib/format';
import { useReference } from '../../lib/reference';
import { buildChips, useList } from '../../lib/useList';

interface AuditRow {
  id: number;
  at: string;
  user_id: number | null;
  user_name: string | null;
  role: string | null;
  record_type: string;
  record_id: number | null;
  record_ref: string | null;
  action: string;
  before_json: string | null;
  after_json: string | null;
  sites_json: string;
  source: string | null;
  channel: string;
}

function summary(a: AuditRow): string {
  const after = a.after_json ? (JSON.parse(a.after_json) as Record<string, unknown>) : {};
  const keys = Object.keys(after);
  if (!keys.length) return '—';
  return keys
    .slice(0, 3)
    .map((k) => FIELD_LABELS[k] ?? k)
    .join('، ') + (keys.length > 3 ? ` (+${keys.length - 3})` : '');
}

/** Read-only, append-only audit log. No edit/delete controls exist anywhere. */
export function AuditPage() {
  const { can } = useAuth();
  const ref = useReference();
  const list = useList<AuditRow>('/audit', { enabled: can('audit.view') });
  const [open, setOpen] = useState<number | null>(null);
  const p = list.params;
  if (!can('audit.view')) return <ErrorState error={new ApiError(403, 'لا تملك صلاحية الاطلاع على سجل التدقيق')} />;

  const chips = buildChips(p, {
    user: { label: 'المستخدم', values: Object.fromEntries((ref.data?.users ?? []).map((u) => [String(u.id), u.name])) },
    role: { label: 'الدور', values: ROLE_LABELS },
    action: { label: 'الإجراء', values: AUDIT_ACTION_LABELS },
    record_type: { label: 'نوع السجل', values: AUDIT_ENTITY_LABELS },
    from: { label: 'من' },
    to: { label: 'إلى' },
  });
  const rows = list.query.data?.rows;
  const pages = Math.max(1, Math.ceil((list.query.data?.total ?? 0) / list.pageSize));

  return (
    <div>
      <PageHeader
        title="سجل التدقيق"
        context={`سجل لا يُعدَّل لكل إنشاء وتعديل واعتماد: من فعل، ومتى، وماذا تغيّر. التوقيت المعروض: ${TIMEZONE}`}
        actions={
          <a href={list.exportUrl} className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-subtle">
            <Download className="size-4" aria-hidden /> تصدير CSV
          </a>
        }
      />
      <Card>
        <FilterBar
          q={p.q ?? ''}
          onQ={(v) => list.setFilter('q', v || null)}
          placeholder="بحث بالرقم المرجعي أو اسم المستخدم"
          filters={[
            { key: 'user', label: 'المستخدم', options: (ref.data?.users ?? []).map((u) => ({ value: String(u.id), label: u.name })) },
            { key: 'role', label: 'الدور', options: ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] })) },
            { key: 'action', label: 'الإجراء', options: Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => ({ value, label })) },
            { key: 'record_type', label: 'نوع السجل', options: Object.entries(AUDIT_ENTITY_LABELS).map(([value, label]) => ({ value, label })) },
          ]}
          values={p}
          onChange={list.setFilter}
          chips={chips}
          onClearAll={() => list.set({ user: null, role: null, action: null, record_type: null, from: null, to: null, q: null })}
          total={list.query.data?.total}
          extra={
            <>
              <Input type="date" aria-label="من تاريخ" value={p.from ?? ''} onChange={(e) => list.setFilter('from', e.target.value || null)} className="w-40" />
              <Input type="date" aria-label="إلى تاريخ" value={p.to ?? ''} onChange={(e) => list.setFilter('to', e.target.value || null)} className="w-40" />
            </>
          }
        />
        {list.query.error && <ErrorState error={list.query.error} onRetry={() => list.query.refetch()} />}
        {!rows && list.query.isLoading && (
          <LoadingRegion>
            <Skeleton className="m-4 h-64" />
          </LoadingRegion>
        )}
        {rows && rows.length === 0 && (
          <EmptyState
            description="لا توجد أحداث تطابق عوامل التصفية ضمن نطاقك. امسح الفلاتر أو وسّع نطاق التاريخ."
            action={<Button onClick={() => list.set({ user: null, role: null, action: null, record_type: null, from: null, to: null, q: null })}>مسح الفلاتر</Button>}
          />
        )}
        {rows && rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">سجل التدقيق</caption>
              <thead className="bg-surface-subtle text-xs text-muted">
                <tr>
                  {['الوقت', 'المستخدم', 'الدور', 'نوع السجل ورقمه', 'الإجراء', 'القناة', 'القيم قبل وبعد', ''].map((h) => (
                    <th key={h} scope="col" className="h-11 border-b border-border px-3 text-right font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <Fragment key={a.id}>
                    <tr className={cx('border-b border-border', open === a.id && 'bg-surface-subtle')}>
                      <td className="num px-3 py-2 text-xs whitespace-nowrap" title={a.at}>
                        {fmtDateTime(a.at)}
                      </td>
                      <td className="px-3 py-2">{a.user_name}</td>
                      <td className="px-3 py-2 text-xs">{ROLE_LABELS[a.role as Role] ?? 'النظام'}</td>
                      <td className="px-3 py-2">
                        {AUDIT_ENTITY_LABELS[a.record_type] ?? a.record_type} {a.record_ref && <span className="ref text-muted">{a.record_ref}</span>}
                      </td>
                      <td className="px-3 py-2">{AUDIT_ACTION_LABELS[a.action] ?? a.action}</td>
                      <td className="px-3 py-2 text-xs">{a.channel === 'telegram' ? 'تليجرام' : 'الويب'}</td>
                      <td className="px-3 py-2 text-xs text-muted">{summary(a)}</td>
                      <td className="px-3 py-2">
                        <Button
                          size="sm"
                          variant="quiet"
                          aria-expanded={open === a.id}
                          onClick={() => setOpen(open === a.id ? null : a.id)}
                          icon={<ChevronDown className={cx('size-4 transition-transform', open === a.id && 'rotate-180')} aria-hidden />}
                        >
                          التفاصيل
                        </Button>
                      </td>
                    </tr>
                    {open === a.id && (
                      <tr className="border-b border-border bg-surface-subtle">
                        <td colSpan={8} className="px-3 pb-3">
                          <p className="text-xs text-muted">
                            الطابع الزمني الدقيق: <span className="ltr num">{a.at}</span>
                            {a.source && <> · المصدر: {a.source}</>}
                          </p>
                          <AuditChanges before={a.before_json} after={a.after_json} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows && rows.length > 0 && (
          <nav className="flex items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm" aria-label="ترقيم الصفحات">
            <span className="num text-muted">
              {recordsText(list.query.data?.total ?? 0)} — صفحة {list.page} من {pages}
            </span>
            <div className="flex gap-2">
              <Button size="sm" disabled={list.page <= 1} onClick={() => list.set({ page: String(list.page - 1) }, { resetPage: false })}>
                السابقة
              </Button>
              <Button size="sm" disabled={list.page >= pages} onClick={() => list.set({ page: String(list.page + 1) }, { resetPage: false })}>
                التالية
              </Button>
            </div>
          </nav>
        )}
      </Card>
    </div>
  );
}
