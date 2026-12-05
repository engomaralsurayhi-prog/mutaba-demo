import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, CornerDownLeft, KeyRound, Minus, Pencil, Plus, ShieldAlert, UserX } from 'lucide-react';
import { useState } from 'react';
import {
  POSITION_CATEGORY_LABELS,
  RECORD_TYPES,
  RECORD_TYPE_LABELS,
  ROLES,
  ROLE_LABELS,
  ORG_UNIT_KIND_LABELS,
  type OrgUnitKind,
  type Permission,
  type PositionCategory,
  type Role,
} from '@shared/domain';
import { ActionDialog, type ActionSpec } from '../../components/ActionDialog';
import { Badge } from '../../components/StatusBadge';
import { useToast } from '../../components/Toast';
import { Button, Card, ErrorState, Field, FormError, Input, LoadingRegion, Modal, PageHeader, Select, Skeleton, Tabs, cx } from '../../components/ui';
import { ApiError, apiGet, apiSend } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDateTime } from '../../lib/format';
import { unitOptionLabel, useReference, type OrgUnitRef, type Reference } from '../../lib/reference';
import { useUrlParams } from '../../lib/url';

interface UserRow {
  id: number;
  name: string;
  username: string;
  role: Role;
  title: string | null;
  active: number;
  is_demo: number;
  scope_sites: string;
  scope_departments: string;
  scope_record_types: string;
  scope_units: string;
  org_unit_id: number | null;
  last_login: string | null;
  national_id_last4: string | null;
  has_credentials?: number;
  invite_pending?: number;
}
interface TgUser {
  id: number;
  telegram_linked: number;
}

const parse = (s: string): string[] => {
  try {
    return JSON.parse(s) as string[];
  } catch {
    return [];
  }
};

const TABS = [
  { key: 'users', label: 'المستخدمون' },
  { key: 'roles', label: 'الأدوار' },
  { key: 'scopes', label: 'النطاقات' },
  { key: 'org', label: 'الهيكل التنظيمي' },
  { key: 'lists', label: 'القوائم المرجعية' },
];

export function AdminPage() {
  const { can } = useAuth();
  const { params, set } = useUrlParams();
  const tab = TABS.find((t) => t.key === params.tab)?.key ?? 'users';
  if (!can('admin.manage')) {
    return <ErrorState error={new ApiError(403, 'هذه الصفحة لمدير المنصة فقط')} />;
  }
  return (
    <div>
      <PageHeader title="الإدارة" context="إدارة المستخدمين وأدوارهم ونطاقاتهم، والهيكل التنظيمي، والقوائم المرجعية." />
      <Card>
        <div className="px-4 pt-2">
          <Tabs label="أقسام الإدارة" tabs={TABS} value={tab} onChange={(v) => set({ tab: v === 'users' ? null : v })} />
        </div>
        {tab === 'users' && <UsersTab />}
        {tab === 'roles' && <RolesTab />}
        {tab === 'scopes' && <ScopesTab />}
        {tab === 'org' && <OrgTab />}
        {tab === 'lists' && <ListsTab />}
      </Card>
    </div>
  );
}

function scopeText(list: string[], ref: Reference | undefined, kind: 'sites' | 'departments' | 'types' | 'units'): string {
  if (list.includes('*')) return 'الكل';
  if (kind === 'units') return list.map((u) => ref?.units.find((x) => String(x.id) === u)?.name ?? u).join('، ');
  if (kind === 'sites') return list.map((s) => ref?.sites.find((x) => x.id === s)?.name ?? s).join('، ');
  if (kind === 'departments') return list.map((d) => ref?.departments.find((x) => String(x.id) === d)?.name ?? d).join('، ');
  return list.map((t) => RECORD_TYPE_LABELS[t as keyof typeof RECORD_TYPE_LABELS] ?? t).join('، ');
}

function UsersTab() {
  const ref = useReference();
  const users = useQuery({ queryKey: ['/admin/users'], queryFn: () => apiGet<UserRow[]>('/admin/users') });
  const tg = useQuery({ queryKey: ['/telegram/admin-links'], queryFn: () => apiGet<TgUser[]>('/telegram/admin-links') });
  const [editing, setEditing] = useState<UserRow | 'new' | null>(null);
  const [confirm, setConfirm] = useState<ActionSpec | null>(null);
  const [invite, setInvite] = useState<{ name: string; url: string; expires_at: string } | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const issueInvite = async (u: UserRow) => {
    try {
      const r = await apiSend<{ path: string; expires_at: string }>('POST', `/admin/users/${u.id}/invite`);
      setInvite({ name: u.name, url: `${window.location.origin}${r.path}`, expires_at: r.expires_at });
      void qc.invalidateQueries({ queryKey: ['/admin/users'] });
    } catch (e) {
      toast('error', e instanceof Error ? e.message : 'تعذر إصدار الدعوة');
    }
  };
  const askRevoke = (u: UserRow) =>
    setConfirm({
      title: 'إلغاء بيانات الدخول',
      confirmLabel: 'إلغاء الدخول',
      variant: 'danger',
      summary: `ستُحذف كلمة مرور «${u.name}» وربط تطبيق المصادقة، وتنتهي جلساته فوراً. يحتاج دعوة جديدة ليدخل مرة أخرى.`,
      fields: [],
      submit: () => apiSend('DELETE', `/admin/users/${u.id}/credentials`),
      successMessage: 'تم إلغاء بيانات الدخول',
    });
  const linked = new Set((tg.data ?? []).filter((x) => x.telegram_linked).map((x) => x.id));
  const askUnlink = (u: UserRow) =>
    setConfirm({
      title: 'إلغاء ربط تليجرام',
      confirmLabel: 'إلغاء الربط',
      variant: 'danger',
      summary: `سيتوقف وصول إشعارات المنصة إلى تليجرام للمستخدم «${u.name}»، ويُسجَّل الإجراء في سجل التدقيق.`,
      fields: [],
      submit: () => apiSend('DELETE', `/telegram/admin-links/${u.id}`),
      successMessage: 'تم إلغاء ربط تليجرام',
    });
  return (
    <div className="p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">دخول «الطرف الثاني» ليس ضمن النسخة الأولى — لا يُتاح إنشاء حسابات له حتى يُحسم.</p>
        <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={() => setEditing('new')}>
          مستخدم جديد
        </Button>
      </div>
      {users.error && <ErrorState error={users.error} onRetry={() => users.refetch()} />}
      {users.isLoading && (
        <LoadingRegion>
          <Skeleton className="h-48" />
        </LoadingRegion>
      )}
      {users.data && (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm">
            <thead className="bg-surface-subtle text-xs text-muted">
              <tr>
                {['الاسم', 'الحساب', 'الدور', 'الوحدة التنظيمية', 'المواقع', 'المجالات', 'أنواع السجلات', 'تليجرام', 'الدخول', 'الحالة', 'آخر دخول', ''].map((h) => (
                  <th key={h} scope="col" className="h-11 px-3 text-right font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {users.data.map((u) => (
                <tr key={u.id} className="border-t border-border">
                  <td className="px-3 py-2">
                    <span className="font-medium">{u.name}</span>
                    {u.is_demo ? <span className="mr-2 rounded-sm bg-warning-soft px-1 text-xs text-warning">تجريبي</span> : null}
                  </td>
                  <td className="ref px-3 py-2">
                    {u.username}
                    <span className="block text-xs text-muted">{u.national_id_last4 ? `هوية ••••${u.national_id_last4}` : 'بلا هوية مرتبطة'}</span>
                  </td>
                  <td className="px-3 py-2">{ROLE_LABELS[u.role]}</td>
                  <td className="px-3 py-2 text-xs">
                    {ref.data?.units.find((x) => x.id === u.org_unit_id)?.name ?? '—'}
                    <span className="block text-muted">النطاق: {scopeText(parse(u.scope_units), ref.data, 'units')}</span>
                  </td>
                  <td className="px-3 py-2 text-xs">{scopeText(parse(u.scope_sites), ref.data, 'sites')}</td>
                  <td className="px-3 py-2 text-xs">{scopeText(parse(u.scope_departments), ref.data, 'departments')}</td>
                  <td className="px-3 py-2 text-xs">{scopeText(parse(u.scope_record_types), ref.data, 'types')}</td>
                  <td className="px-3 py-2 text-xs">
                    {linked.has(u.id) ? (
                      <span className="inline-flex items-center gap-2">
                        <Badge tone="success">مربوط</Badge>
                        <Button size="sm" variant="danger-outline" onClick={() => askUnlink(u)}>
                          إلغاء الربط
                        </Button>
                      </span>
                    ) : (
                      <span className="text-muted">غير مربوط</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    <div className="flex flex-col items-start gap-1">
                      {u.has_credentials ? <Badge tone="success">مفعّل</Badge> : u.invite_pending ? <Badge tone="warning">دعوة مُرسلة</Badge> : <Badge tone="neutral">بلا دخول</Badge>}
                      {u.active ? (
                        <div className="flex gap-1">
                          <Button size="sm" variant="quiet" icon={<KeyRound className="size-3.5" aria-hidden />} onClick={() => void issueInvite(u)}>
                            {u.has_credentials ? 'دعوة جديدة' : 'دعوة'}
                          </Button>
                          {(u.has_credentials || u.invite_pending) ? (
                            <Button size="sm" variant="quiet" icon={<UserX className="size-3.5" aria-hidden />} onClick={() => askRevoke(u)}>
                              إلغاء
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </td>
                  <td className="px-3 py-2">{u.active ? <Badge tone="success">نشط</Badge> : <Badge tone="neutral">معطل</Badge>}</td>
                  <td className="num px-3 py-2 text-xs">{fmtDateTime(u.last_login)}</td>
                  <td className="px-3 py-2">
                    <Button size="sm" variant="quiet" icon={<Pencil className="size-4" aria-hidden />} onClick={() => setEditing(u)}>
                      تعديل
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <UserForm user={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <ActionDialog spec={confirm} onClose={() => setConfirm(null)} />
      <Modal
        open={!!invite}
        title={`دعوة دخول — ${invite?.name ?? ''}`}
        onClose={() => setInvite(null)}
        footer={
          <Button
            variant="primary"
            icon={<Copy className="size-4" aria-hidden />}
            onClick={() => {
              if (invite) void navigator.clipboard?.writeText(invite.url).then(() => toast('success', 'تم نسخ رابط الدعوة'));
            }}
          >
            نسخ الرابط
          </Button>
        }
      >
        {invite && (
          <div className="space-y-3 text-sm">
            <p>أرسل هذا الرابط للشخص نفسه مباشرة. يعمل مرة واحدة، وينتهي في {fmtDateTime(invite.expires_at)}.</p>
            <p dir="ltr" className="select-all break-all rounded-sm border border-border bg-surface-subtle p-2 font-mono text-xs">
              {invite.url}
            </p>
            <p className="text-xs text-muted">لن يظهر الرابط مرة أخرى. إن ضاع، أصدر دعوة جديدة (تُلغى السابقة تلقائياً).</p>
          </div>
        )}
      </Modal>
    </div>
  );
}

function MultiCheck({ legend, options, value, onChange }: { legend: string; options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  const all = value.includes('*');
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">
        {legend} <span className="text-danger">*</span>
      </legend>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={all} onChange={(e) => onChange(e.target.checked ? ['*'] : [])} />
        الكل
      </label>
      <div className="flex flex-wrap gap-3">
        {options.map((o) => (
          <label key={o.value} className={cx('flex items-center gap-2 text-sm', all && 'text-disabled')}>
            <input
              type="checkbox"
              disabled={all}
              className="size-4 accent-[var(--color-primary)]"
              checked={all || value.includes(o.value)}
              onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((x) => x !== o.value))}
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// Static classes: the CSP forbids inline style attributes, and Tailwind only emits classes it can see.
const TREE_INDENT = ['ps-3', 'ps-10', 'ps-16', 'ps-22'];
const PICKER_INDENT = ['ps-0', 'ps-5', 'ps-10', 'ps-15'];

/** Unit scope: each checked unit covers everything under it, so its sub-units show as included. */
function UnitScopePicker({ units, value, onChange }: { units: OrgUnitRef[]; value: string[]; onChange: (v: string[]) => void }) {
  const all = value.includes('*');
  const byId = new Map(units.map((u) => [u.id, u]));
  const coveredByAncestor = (u: OrgUnitRef) => {
    for (let p = u.parent_id; p != null; p = byId.get(p)?.parent_id ?? null) if (value.includes(String(p))) return true;
    return false;
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">
        نطاق الوحدات التنظيمية <span className="text-danger">*</span>
      </legend>
      <p className="text-xs text-muted">اختيار وحدة يشمل كل ما تحتها في الهيكل.</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={all} onChange={(e) => onChange(e.target.checked ? ['*'] : [])} />
        كل الوحدات
      </label>
      <div className="max-h-56 overflow-y-auto rounded-sm border border-border p-2">
        {units.map((u) => {
          const inherited = !all && coveredByAncestor(u);
          return (
            <label key={u.id} className={cx('flex items-center gap-2 py-0.5 text-sm', PICKER_INDENT[Math.min(u.depth, 3)], (all || inherited) && 'text-disabled')}>
              <input
                type="checkbox"
                disabled={all || inherited}
                className="size-4 accent-[var(--color-primary)]"
                checked={all || inherited || value.includes(String(u.id))}
                onChange={(e) => onChange(e.target.checked ? [...value, String(u.id)] : value.filter((x) => x !== String(u.id)))}
              />
              {u.name}
              {!u.active && <span className="text-xs text-muted">(معطّلة)</span>}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function UserForm({ user, onClose }: { user: UserRow | null; onClose: () => void }) {
  const ref = useReference();
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(user?.name ?? '');
  const [username, setUsername] = useState(user?.username ?? '');
  const [role, setRole] = useState<Role>(user?.role ?? 'supervisor');
  const [active, setActive] = useState(user ? !!user.active : true);
  // The national ID is never sent back by the server; leaving this empty keeps the current mapping.
  const [nationalId, setNationalId] = useState('');
  const [clearNid, setClearNid] = useState(false);
  const [sites, setSites] = useState<string[]>(user ? parse(user.scope_sites) : ['*']);
  const [depts, setDepts] = useState<string[]>(user ? parse(user.scope_departments) : ['*']);
  const [types, setTypes] = useState<string[]>(user ? parse(user.scope_record_types) : ['*']);
  const [units, setUnits] = useState<string[]>(user ? parse(user.scope_units) : ['*']);
  const [homeUnit, setHomeUnit] = useState<string>(user?.org_unit_id ? String(user.org_unit_id) : '');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const preview = useQuery({
    queryKey: ['scope-preview', role, sites, depts, types, units],
    queryFn: () =>
      apiSend<{ counts: Record<string, number | null>; note: string | null }>('POST', '/admin/scope-preview', { role, scope_sites: sites, scope_departments: depts, scope_record_types: types, scope_units: units }),
    enabled: sites.length > 0 && depts.length > 0 && types.length > 0 && units.length > 0,
  });

  const scopeChanged =
    !user ||
    user.role !== role ||
    JSON.stringify(parse(user.scope_sites)) !== JSON.stringify(sites) ||
    JSON.stringify(parse(user.scope_departments)) !== JSON.stringify(depts) ||
    JSON.stringify(parse(user.scope_record_types)) !== JSON.stringify(types) ||
    JSON.stringify(parse(user.scope_units)) !== JSON.stringify(units);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        name,
        username,
        role,
        active,
        scope_sites: sites,
        scope_departments: depts,
        scope_record_types: types,
        scope_units: units,
        org_unit_id: homeUnit || null,
      };
      if (clearNid) body.national_id = '';
      else if (nationalId.trim()) body.national_id = nationalId.trim();
      if (user) await apiSend('PATCH', `/admin/users/${user.id}`, body);
      else await apiSend('POST', '/admin/users', body);
      await qc.invalidateQueries();
      toast('success', user ? 'تم حفظ التعديلات' : 'تم إنشاء المستخدم');
      onClose();
    } catch (e) {
      setError(e);
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={user ? `تعديل المستخدم — ${user.name}` : 'مستخدم جديد'}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        confirming ? (
          <>
            <span className="ml-auto flex items-center gap-2 text-sm text-warning">
              <ShieldAlert className="size-4" aria-hidden /> تأكيد تغيير النطاق؟ سيطبَّق فوراً على كل استعلام في الخادم.
            </span>
            <Button onClick={() => setConfirming(false)} disabled={busy}>
              رجوع
            </Button>
            <Button variant="primary" loading={busy} onClick={save}>
              تأكيد وحفظ
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>إلغاء</Button>
            <Button variant="primary" onClick={() => (scopeChanged ? setConfirming(true) : save())}>
              حفظ
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <FormError error={error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="الاسم" required>
            {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label="الحساب" required hint="أحرف لاتينية وأرقام">
            {(id, d) => <Input id={id} aria-describedby={d} className="ltr" value={username} onChange={(e) => setUsername(e.target.value)} />}
          </Field>
          <Field label="الدور" required hint="الاعتماد حصراً لدور «معتمد»؛ مدير المنصة لا يرث صلاحية الاعتماد">
            {(id, d) => (
              <Select id={id} aria-describedby={d} value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field
            label="رقم الهوية الوطنية / الإقامة (للدخول عبر نفاذ)"
            hint={user?.national_id_last4 ? `مرتبط حالياً بهوية تنتهي بـ ${user.national_id_last4} — اتركه فارغاً للإبقاء عليه` : 'لا تُحفظ الهوية نفسها؛ يُحفظ أثرها المشفّر وآخر 4 أرقام فقط'}
          >
            {(id, d) => (
              <Input
                id={id}
                aria-describedby={d}
                className="ltr num"
                inputMode="numeric"
                autoComplete="off"
                maxLength={10}
                value={nationalId}
                disabled={clearNid}
                onChange={(e) => setNationalId(e.target.value.replace(/[^0-9٠-٩]/g, ''))}
              />
            )}
          </Field>
          {user?.national_id_last4 && (
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input type="checkbox" className="size-4 accent-[var(--color-danger)]" checked={clearNid} onChange={(e) => setClearNid(e.target.checked)} />
              إلغاء ربط الهوية
            </label>
          )}
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={active} onChange={(e) => setActive(e.target.checked)} />
            حساب نشط
          </label>
        </div>
        <Field label="الوحدة التنظيمية للمستخدم" hint="ما ينشئه المستخدم يُنسب إلى وحدته افتراضياً">
          {(id, d) => (
            <Select id={id} aria-describedby={d} value={homeUnit} onChange={(e) => setHomeUnit(e.target.value)}>
              <option value="">— غير محددة —</option>
              {(ref.data?.units ?? [])
                .filter((u) => u.active || String(u.id) === homeUnit)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {unitOptionLabel(u)}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <UnitScopePicker units={ref.data?.units ?? []} value={units} onChange={setUnits} />
        <MultiCheck legend="المواقع" options={(ref.data?.sites ?? []).map((s) => ({ value: s.id, label: s.name }))} value={sites} onChange={setSites} />
        <MultiCheck legend="المجالات" options={(ref.data?.departments ?? []).map((d) => ({ value: String(d.id), label: d.name }))} value={depts} onChange={setDepts} />
        <MultiCheck legend="أنواع السجلات" options={RECORD_TYPES.map((t) => ({ value: t, label: RECORD_TYPE_LABELS[t] }))} value={types} onChange={setTypes} />
        <div className="rounded-sm border border-border bg-surface-subtle p-3 text-sm" aria-live="polite">
          <p className="mb-2 font-semibold">معاينة النطاق — السجلات التي يمكن الوصول إليها</p>
          {preview.data ? (
            <ul className="grid grid-cols-2 gap-1 sm:grid-cols-3">
              {RECORD_TYPES.map((t) => (
                <li key={t}>
                  {RECORD_TYPE_LABELS[t]}: <span className="num font-medium">{preview.data.counts[t] ?? 'لا وصول'}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">حدد الوحدات والمواقع والمجالات وأنواع السجلات لعرض المعاينة.</p>
          )}
          {preview.data?.note && <p className="mt-2 text-xs text-muted">{preview.data.note}</p>}
        </div>
      </div>
    </Modal>
  );
}

const PERMISSION_ROWS: { label: string; perm: Permission | null; note?: Partial<Record<Role, string>> }[] = [
  { label: 'عرض اللوحة والمؤشرات', perm: 'dashboard.view', note: { executor: 'المسند إليه فقط' } },
  { label: 'إنشاء معاملة/مهمة/ملاحظة', perm: 'records.create' },
  { label: 'إسناد وتحويل', perm: 'records.assign' },
  { label: 'تحديث الحالة ورفع رد', perm: 'records.update', note: { executor: 'المسند إليه' } },
  { label: 'مراجعة مخرج وإعادته', perm: 'deliverable.review' },
  { label: 'اعتماد مخرج', perm: 'deliverable.approve' },
  { label: 'مراجعة مبررات الغياب', perm: 'justification.review' },
  { label: 'الاطلاع على وثائق الموظف الخاصة', perm: 'employee.private_docs', note: { supervisor: 'حسب الإذن', approver: 'حسب الإذن' } },
  { label: 'عرض الوقائع التعاقدية', perm: 'facts.view' },
  { label: 'إدارة المستخدمين والأدوار', perm: 'admin.manage' },
  { label: 'الاطلاع على سجل التدقيق', perm: 'audit.view', note: { leader: 'ضمن النطاق', supervisor: 'ضمن النطاق', approver: 'ضمن النطاق' } },
];

function RolesTab() {
  const ref = useReference();
  return (
    <div className="p-4">
      <p className="mb-4 text-sm text-muted">مصفوفة الصلاحيات كما وردت في التصور المعتمد. الاعتماد حصراً لدور «معتمد» ويُفرض في الخادم. دور «ممثل الطرف الثاني» غير مدرج في النسخة الأولى (للحسم).</p>
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full text-sm">
          <thead className="bg-surface-subtle text-xs text-muted">
            <tr>
              <th scope="col" className="h-11 px-3 text-right font-semibold">
                الإجراء
              </th>
              {ROLES.map((r) => (
                <th key={r} scope="col" className="px-3 text-center font-semibold">
                  {ROLE_LABELS[r]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PERMISSION_ROWS.map((row) => (
              <tr key={row.label} className="border-t border-border">
                <th scope="row" className="px-3 py-2 text-right font-normal">
                  {row.label}
                </th>
                {ROLES.map((r) => {
                  const has = !!row.perm && !!ref.data?.roles.find((x) => x.key === r)?.permissions.includes(row.perm);
                  return (
                    <td key={r} className="px-3 py-2 text-center">
                      {has ? (
                        <span className="inline-flex flex-col items-center text-success">
                          <Check className="size-4" aria-label="مسموح" />
                          {row.note?.[r] && <span className="text-xs text-muted">{row.note[r]}</span>}
                        </span>
                      ) : (
                        <Minus className="mx-auto size-4 text-disabled" aria-label="غير مسموح" />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ScopesTab() {
  const ref = useReference();
  const users = useQuery({ queryKey: ['/admin/users'], queryFn: () => apiGet<UserRow[]>('/admin/users') });
  return (
    <div className="p-4">
      <p className="mb-4 text-sm text-muted">لكل مستخدم نطاق = الوحدات التنظيمية × المواقع × المجالات × أنواع السجلات. يُطبَّق في الخادم على كل استعلام وكل طلب مباشر بالرقم، وأي سجل خارج النطاق يُعامل كغير موجود.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {users.data?.map((u) => (
          <div key={u.id} className="rounded-md border border-border p-3">
            <p className="font-medium">
              {u.name} <span className="text-xs text-muted">— {ROLE_LABELS[u.role]}</span>
            </p>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted">الوحدات</dt>
              <dd>{scopeText(parse(u.scope_units), ref.data, 'units')}</dd>
              <dt className="text-muted">المواقع</dt>
              <dd>{scopeText(parse(u.scope_sites), ref.data, 'sites')}</dd>
              <dt className="text-muted">المجالات</dt>
              <dd>{scopeText(parse(u.scope_departments), ref.data, 'departments')}</dd>
              <dt className="text-muted">أنواع السجلات</dt>
              <dd>{scopeText(parse(u.scope_record_types), ref.data, 'types')}</dd>
              {u.role === 'executor' && (
                <>
                  <dt className="text-muted">تقييد إضافي</dt>
                  <dd>السجلات المسندة إليه فقط</dd>
                </>
              )}
            </dl>
          </div>
        ))}
      </div>
    </div>
  );
}

interface PositionRow {
  id: number;
  title: string;
  category: PositionCategory;
  site_id: string | null;
  site_name: string | null;
  required_count: number;
  count_confirmed: number;
  is_key: number;
  is_loaded: number;
  approved_occupied: number;
}

function ListsTab() {
  const ref = useReference();
  const positions = useQuery({ queryKey: ['/admin/positions'], queryFn: () => apiGet<PositionRow[]>('/admin/positions') });
  const [action, setAction] = useState<ActionSpec | null>(null);
  return (
    <div className="flex flex-col gap-6 p-4">
      <section>
        <h2 className="mb-2 text-base font-semibold">المواقع</h2>
        <p className="mb-3 text-xs text-muted">الأسماء الحالية مؤقتة كما وردت في المستند، وتُستبدل بالأسماء الفعلية عند توفرها. لا يُفترض حل تعارض «الميقات».</p>
        <ul className="flex flex-wrap gap-3">
          {ref.data?.sites.map((s) => (
            <li key={s.id} className="flex items-center gap-2 rounded-md border border-border px-3 py-2">
              <span className="font-medium">{s.name}</span>
              <span className="ref text-xs text-muted">{s.id}</span>
              <Button
                size="sm"
                variant="quiet"
                onClick={() =>
                  setAction({
                    title: `تعديل اسم الموقع ${s.id}`,
                    confirmLabel: 'حفظ',
                    successMessage: 'تم تحديث اسم الموقع',
                    fields: [{ name: 'name', label: 'اسم الموقع', type: 'text', required: true, defaultValue: s.name }],
                    submit: (v) => apiSend('PATCH', `/admin/sites/${s.id}`, v),
                  })
                }
              >
                تعديل
              </Button>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-base font-semibold">المجالات</h2>
          <Button
            size="sm"
            icon={<Plus className="size-4" aria-hidden />}
            onClick={() =>
              setAction({
                title: 'إدارة جديدة',
                confirmLabel: 'إضافة',
                successMessage: 'تمت إضافة الإدارة',
                fields: [{ name: 'name', label: 'اسم الإدارة', type: 'text', required: true }],
                submit: (v) => apiSend('POST', '/admin/departments', v),
              })
            }
          >
            إضافة إدارة
          </Button>
        </div>
        <ul className="flex flex-wrap gap-2">
          {ref.data?.departments.map((d) => (
            <li key={d.id}>
              <button
                type="button"
                className="rounded-sm border border-border px-3 py-1.5 text-sm hover:bg-surface-subtle"
                onClick={() =>
                  setAction({
                    title: 'تعديل الإدارة',
                    confirmLabel: 'حفظ',
                    successMessage: 'تم تحديث الإدارة',
                    fields: [{ name: 'name', label: 'اسم الإدارة', type: 'text', required: true, defaultValue: d.name }],
                    submit: (v) => apiSend('PATCH', `/admin/departments/${d.id}`, v),
                  })
                }
              >
                {d.name}
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2 className="mb-2 text-base font-semibold">الوظائف المطلوبة لكل موقع</h2>
        <p className="mb-3 text-xs text-warning">الأعداد وقائمة «المناصب الرئيسية» إعدادات قابلة للتعديل لحين اعتماد جدول الكميات — لا تُستنتج من المنصة.</p>
        {positions.error && <ErrorState error={positions.error} onRetry={() => positions.refetch()} />}
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm">
            <thead className="bg-surface-subtle text-xs text-muted">
              <tr>
                {['الوظيفة', 'الفئة', 'الموقع', 'المطلوب', 'المعتمد المشغول', 'رئيسية', 'محمّلة', 'العدد مؤكد', ''].map((h) => (
                  <th key={h} scope="col" className="h-11 px-3 text-right font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {positions.data?.map((p) => (
                <tr key={p.id} className="border-t border-border">
                  <td className="px-3 py-2">{p.title}</td>
                  <td className="px-3 py-2 text-xs">{POSITION_CATEGORY_LABELS[p.category]}</td>
                  <td className="px-3 py-2 text-xs">{p.site_name ?? 'كل المواقع'}</td>
                  <td className="num px-3 py-2">{p.required_count}</td>
                  <td className="num px-3 py-2">{p.approved_occupied}</td>
                  <td className="px-3 py-2">{p.is_key ? 'نعم' : '—'}</td>
                  <td className="px-3 py-2">{p.is_loaded ? 'نعم' : '—'}</td>
                  <td className="px-3 py-2">{p.count_confirmed ? <Badge tone="success">مؤكد</Badge> : <Badge tone="warning">عدد افتراضي — للحسم</Badge>}</td>
                  <td className="px-3 py-2">
                    <Button
                      size="sm"
                      variant="quiet"
                      onClick={() =>
                        setAction({
                          title: `تعديل الوظيفة — ${p.title}`,
                          confirmLabel: 'حفظ',
                          successMessage: 'تم تحديث الوظيفة',
                          fields: [
                            { name: 'required_count', label: 'العدد المطلوب', type: 'text', required: true, defaultValue: String(p.required_count) },
                            { name: 'is_key', label: 'وظيفة رئيسية', type: 'checkbox', defaultValue: p.is_key ? 'true' : 'false' },
                            { name: 'is_loaded', label: 'محمّلة خارج جدول الكميات', type: 'checkbox', defaultValue: p.is_loaded ? 'true' : 'false' },
                            { name: 'count_confirmed', label: 'العدد مؤكد من جدول الكميات', type: 'checkbox', defaultValue: p.count_confirmed ? 'true' : 'false' },
                          ],
                          submit: (v) => apiSend('PATCH', `/admin/positions/${p.id}`, v),
                        })
                      }
                    >
                      تعديل
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <ActionDialog spec={action} onClose={() => setAction(null)} />
    </div>
  );
}

/* ───────────────────────── organisation chart ───────────────────────── */

const KIND_OPTIONS = (Object.keys(ORG_UNIT_KIND_LABELS) as OrgUnitKind[]).filter((k) => k !== 'general').map((k) => ({ value: k, label: ORG_UNIT_KIND_LABELS[k] }));

function OrgTab() {
  const ref = useReference();
  const q = useQuery({
    queryKey: ['/admin/org-units'],
    queryFn: () => apiGet<{ units: OrgUnitRef[]; usage: Record<string, { users: number; records: number }> }>('/admin/org-units'),
  });
  const [action, setAction] = useState<ActionSpec | null>(null);
  const qc = useQueryClient();
  const units = q.data?.units ?? [];
  const sites = (ref.data?.sites ?? []).map((s) => ({ value: s.id, label: s.name }));
  const done = () => qc.invalidateQueries();
  const parentOptions = (exclude?: OrgUnitRef) => {
    // A unit cannot move under itself or one of its sub-units.
    const banned = new Set<number>();
    if (exclude) {
      banned.add(exclude.id);
      for (const u of units) if (u.parent_id != null && banned.has(u.parent_id)) banned.add(u.id);
    }
    return units.filter((u) => u.active && !banned.has(u.id)).map((u) => ({ value: String(u.id), label: unitOptionLabel(u) }));
  };

  const add = (parent: OrgUnitRef) =>
    setAction({
      title: `وحدة جديدة تحت «${parent.name}»`,
      confirmLabel: 'إضافة',
      successMessage: 'أُضيفت الوحدة',
      fields: [
        { name: 'name', label: 'الاسم', type: 'text', required: true },
        { name: 'kind', label: 'المستوى', type: 'select', required: true, options: KIND_OPTIONS, defaultValue: parent.kind === 'general' ? 'administration' : 'section' },
        { name: 'site_id', label: 'الموقع المرتبط (للإدارات الميدانية)', type: 'select', options: sites, defaultValue: parent.site_id ?? '' },
      ],
      submit: async (v) => {
        await apiSend('POST', '/admin/org-units', { ...v, parent_id: parent.id });
        await done();
      },
    });

  const edit = (u: OrgUnitRef) =>
    setAction({
      title: `تعديل «${u.name}»`,
      confirmLabel: 'حفظ',
      successMessage: 'حُفظت التعديلات',
      summary: 'نقل الوحدة ينقل معها وحداتها الفرعية وسجلاتها. يُسجَّل كل تعديل في سجل التدقيق.',
      fields: [
        { name: 'name', label: 'الاسم', type: 'text', required: true, defaultValue: u.name },
        ...(u.parent_id == null
          ? []
          : ([
              { name: 'kind', label: 'المستوى', type: 'select', required: true, options: KIND_OPTIONS, defaultValue: u.kind },
              { name: 'parent_id', label: 'تتبع لـ', type: 'select', required: true, options: parentOptions(u), defaultValue: String(u.parent_id) },
              { name: 'site_id', label: 'الموقع المرتبط', type: 'select', options: sites, defaultValue: u.site_id ?? '' },
            ] as ActionSpec['fields'])),
      ],
      submit: async (v) => {
        await apiSend('PATCH', `/admin/org-units/${u.id}`, v);
        await done();
      },
    });

  const toggle = (u: OrgUnitRef) =>
    setAction({
      title: u.active ? `تعطيل «${u.name}»` : `تفعيل «${u.name}»`,
      confirmLabel: u.active ? 'تعطيل' : 'تفعيل',
      variant: u.active ? 'danger' : 'primary',
      successMessage: u.active ? 'عُطّلت الوحدة' : 'فُعّلت الوحدة',
      summary: u.active ? 'لا تُحذف الوحدة ولا سجلاتها؛ تبقى السجلات ظاهرة لمن في نطاقه، ولا تُنشأ سجلات جديدة فيها.' : undefined,
      fields: [],
      submit: async () => {
        await apiSend('PATCH', `/admin/org-units/${u.id}`, { active: !u.active });
        await done();
      },
    });

  return (
    <div className="p-4">
      <p className="mb-4 text-sm text-muted">
        الهيكل التنظيمي للإدارة العامة. كل سجل ينتمي لوحدة واحدة، ونطاق المستخدم بالوحدات يشمل الوحدة وكل ما تحتها. الأسماء قابلة للتعديل هنا ولا تُكتب في الكود.
      </p>
      {q.isLoading && (
        <LoadingRegion>
          <Skeleton className="h-48" />
        </LoadingRegion>
      )}
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {q.data && (
        <ul className="rounded-md border border-border">
          {units.map((u) => {
            const use = q.data.usage[String(u.id)];
            return (
              <li key={u.id} className={cx('flex flex-wrap items-center gap-2 border-t border-border py-2 pe-3 first:border-t-0', TREE_INDENT[Math.min(u.depth, 3)], !u.active && 'bg-surface-subtle text-muted')}>
                {u.depth > 0 && <CornerDownLeft className="size-4 text-muted" aria-hidden />}
                <span className={cx(u.depth === 0 ? 'font-semibold' : 'font-medium')}>{u.name}</span>
                <Badge tone="neutral" icon={null}>{ORG_UNIT_KIND_LABELS[u.kind]}</Badge>
                {u.site_id && <span className="text-xs text-muted">{ref.data?.sites.find((s) => s.id === u.site_id)?.name}</span>}
                {!u.active && <Badge tone="warning">معطّلة</Badge>}
                <span className="text-xs text-muted">
                  <span className="num">{use?.users ?? 0}</span> مستخدم · <span className="num">{use?.records ?? 0}</span> سجل
                </span>
                <span className="mr-auto flex gap-1">
                  {u.active ? (
                    <Button size="sm" onClick={() => add(u)} aria-label={`إضافة وحدة تحت ${u.name}`}>
                      <Plus className="size-4" aria-hidden /> وحدة فرعية
                    </Button>
                  ) : null}
                  <Button size="sm" onClick={() => edit(u)} aria-label={`تعديل ${u.name}`}>
                    <Pencil className="size-4" aria-hidden /> تعديل
                  </Button>
                  {u.parent_id != null && (
                    <Button size="sm" variant={u.active ? 'danger-outline' : 'secondary'} onClick={() => toggle(u)}>
                      {u.active ? 'تعطيل' : 'تفعيل'}
                    </Button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {action && <ActionDialog spec={action} onClose={() => setAction(null)} />}
    </div>
  );
}
