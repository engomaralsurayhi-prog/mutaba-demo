import { History, MessageSquare } from 'lucide-react';
import { useState } from 'react';
import { AUDIT_ACTION_LABELS, AUDIT_ENTITY_LABELS, ROLE_LABELS, type Role } from '@shared/domain';
import { TIMEZONE, fmtDateTime } from '../lib/format';
import { cx } from './ui';

export interface AuditEntry {
  id: number;
  at: string;
  user_name: string | null;
  role: string | null;
  record_type: string;
  record_ref: string | null;
  action: string;
  before_json: string | null;
  after_json: string | null;
  source: string | null;
}

export interface CommentEntry {
  id: number;
  kind: string;
  body: string;
  author_name: string;
  author_role: string;
  created_at: string;
}

/** Field names → Arabic labels for before/after display. */
export const FIELD_LABELS: Record<string, string> = {
  subject: 'الموضوع',
  type: 'النوع',
  site_id: 'الموقع',
  sites: 'المواقع',
  department_id: 'المجال',
  org_unit_id: 'الوحدة التنظيمية',
  related_party: 'الجهة ذات العلاقة',
  received_date: 'تاريخ الاستلام',
  due_date: 'الموعد المستهدف',
  priority: 'الأولوية',
  owner_id: 'المسؤول',
  next_party: 'الجهة المطلوب منها الإجراء',
  next_party_name: 'اسم الجهة',
  next_step: 'الخطوة التالية',
  status: 'الحالة',
  closed_date: 'تاريخ الإغلاق',
  outcome: 'نتيجة المعالجة',
  meeting_id: 'الاجتماع',
  deliverable_id: 'المخرج',
  observation_id: 'الملاحظة',
  name: 'الاسم',
  clause_ref: 'مرجع البند',
  reviewer_id: 'المراجع',
  approver_id: 'المعتمد',
  approval_due: 'موعد الاعتماد',
  submission_due: 'موعد التقديم',
  current_version: 'الإصدار',
  review_date: 'تاريخ المراجعة',
  approved_date: 'تاريخ الاعتماد',
  approved_by: 'المعتمِد',
  approval_decision: 'قرار الاعتماد',
  review_outcome: 'نتيجة المراجعة',
  review_notes: 'ملاحظات المراجعة',
  second_party_reply: 'رد الطرف الثاني',
  review_status: 'نتيجة المراجعة',
  review_note: 'ملاحظة المراجعة',
  corrective_action: 'الإجراء التصحيحي',
  verification_result: 'نتيجة التحقق',
  reopen_count: 'مرات إعادة الفتح',
  responsible_party: 'الجهة المسؤولة',
  follow_up_user_id: 'المتابع',
  severity: 'الأهمية',
  description: 'الوصف',
  location_detail: 'الموقع التفصيلي',
  clause: 'البند المرتبط',
  start_date: 'تاريخ البدء',
  end_date: 'تاريخ الانتهاء',
  decision_note: 'قرار المخول',
  repetition_note: 'معيار التكرار',
  approval_status: 'حالة الاعتماد',
  active: 'نشط',
  role: 'الدور',
  scope_sites: 'نطاق المواقع',
  scope_departments: 'نطاق المجالات',
  scope_units: 'نطاق الوحدات التنظيمية',
  scope_record_types: 'أنواع السجلات',
  required_count: 'العدد المطلوب',
  is_key: 'رئيسية',
  filename: 'اسم الملف',
  text: 'النص',
  task: 'المهمة',
  version: 'الإصدار',
  review_transaction: 'معاملة المراجعة',
  inserted: 'صفوف مستوردة',
  skipped: 'صفوف مستبعدة',
  linked: 'مربوط بتليجرام',
  tg_username: 'معرّف تليجرام',
  notify_assign: 'إشعارات الإسناد والتحويل',
  notify_digest: 'الملخص اليومي',
  notify_reviews: 'إشعارات المراجعة والاعتماد',
  notify_replies: 'إشعارات الردود والإغلاق',
};

function fmtVal(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'نعم' : 'لا';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function AuditChanges({ before, after }: { before: string | null; after: string | null }) {
  const b = before ? (JSON.parse(before) as Record<string, unknown>) : {};
  const a = after ? (JSON.parse(after) as Record<string, unknown>) : {};
  const keys = Array.from(new Set([...Object.keys(b), ...Object.keys(a)]));
  if (!keys.length) return null;
  return (
    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-sm bg-surface-subtle px-3 py-2 text-xs">
      {keys.map((k) => (
        <div key={k} className="contents">
          <dt className="text-muted">{FIELD_LABELS[k] ?? k}</dt>
          <dd className="break-words">
            {k in b && (
              <>
                <span className="text-muted line-through decoration-1">{fmtVal(b[k])}</span>
                <span aria-hidden> ← </span>
                <span className="sr-only"> تغيّر إلى </span>
              </>
            )}
            <span className="font-medium">{fmtVal(a[k])}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Append-only, read-only activity + audit timeline. */
export function Timeline({ audit, comments = [] }: { audit: AuditEntry[]; comments?: CommentEntry[] }) {
  const [expanded, setExpanded] = useState(false);
  const items = [
    ...audit.filter((a) => a.source !== 'comment').map((a) => ({ kind: 'audit' as const, at: a.at, a })),
    ...comments.map((c) => ({ kind: 'comment' as const, at: c.created_at, c })),
  ].sort((x, y) => (x.at < y.at ? 1 : -1));
  const visible = expanded ? items : items.slice(0, 8);
  if (!items.length) return <p className="text-sm text-muted">لا توجد أحداث مسجلة.</p>;
  return (
    <div>
      <p className="mb-3 text-xs text-muted">السجل للإضافة فقط ولا يُعدَّل — التوقيت حسب {TIMEZONE}</p>
      <ol className="relative flex flex-col gap-4 border-r border-border pr-4">
        {visible.map((it) =>
          it.kind === 'audit' ? (
            <li key={`a${it.a.id}`} className="relative">
              <span className="absolute top-1 -right-[23px] flex size-3.5 items-center justify-center rounded-pill border border-border bg-surface">
                <History className="size-2.5 text-muted" aria-hidden />
              </span>
              <p className="text-sm">
                <span className="font-medium">{AUDIT_ACTION_LABELS[it.a.action] ?? it.a.action}</span>
                {it.a.record_type !== 'transaction' && AUDIT_ENTITY_LABELS[it.a.record_type] && (
                  <span className="text-muted"> — {AUDIT_ENTITY_LABELS[it.a.record_type]}</span>
                )}
              </p>
              <p className="text-xs text-muted">
                {it.a.user_name} · {ROLE_LABELS[it.a.role as Role] ?? 'النظام'} · <span className="num">{fmtDateTime(it.a.at)}</span>
                {it.a.source && it.a.source !== 'attachment' ? <> · المصدر: {it.a.source}</> : null}
              </p>
              <AuditChanges before={it.a.before_json} after={it.a.after_json} />
            </li>
          ) : (
            <li key={`c${it.c.id}`} className="relative">
              <span className="absolute top-1 -right-[23px] flex size-3.5 items-center justify-center rounded-pill border border-primary bg-primary-soft">
                <MessageSquare className="size-2.5 text-primary" aria-hidden />
              </span>
              <p className="text-sm font-medium">{it.c.kind === 'reply' ? 'رد' : 'ملاحظة'}</p>
              <p className="text-xs text-muted">
                {it.c.author_name} · {ROLE_LABELS[it.c.author_role as Role]} · <span className="num">{fmtDateTime(it.c.created_at)}</span>
              </p>
              <p className={cx('mt-1 rounded-sm border border-border px-3 py-2 text-sm whitespace-pre-wrap')}>{it.c.body}</p>
            </li>
          ),
        )}
      </ol>
      {items.length > 8 && (
        <button type="button" className="mt-3 text-sm font-medium text-primary hover:underline" onClick={() => setExpanded((e) => !e)}>
          {expanded ? 'عرض أقل' : `عرض كل الأحداث (${items.length})`}
        </button>
      )}
    </div>
  );
}
