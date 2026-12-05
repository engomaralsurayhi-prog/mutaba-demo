import { useQuery } from '@tanstack/react-query';
import { AssistantButton } from '../components/AssistantPanel';
import {
  BarChart3,
  Bell,
  ChevronDown,
  ClipboardList,
  FileText,
  HelpCircle,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  PackageCheck,
  Plus,
  Scale,
  Settings,
  UserCog,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router';
import { PERIODS, PERIOD_LABELS, ROLE_LABELS, type Permission, type RecordType, type Role } from '@shared/domain';
import { apiGet } from '../lib/api';
import { useAuth, useUser } from '../lib/auth';
import { initials } from '../lib/format';
import { unitOptionLabel, useReference } from '../lib/reference';
import { useToast } from '../components/Toast';
import { Select, cx } from '../components/ui';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  type?: RecordType;
  perm?: Permission;
}

const NAV: NavItem[] = [
  { to: '/', label: 'لوحة المعلومات', icon: LayoutDashboard, perm: 'dashboard.view' },
  { to: '/transactions', label: 'المعاملات والمهام', icon: FileText, type: 'transaction' },
  { to: '/deliverables', label: 'مخرجات العقد', icon: PackageCheck, type: 'deliverable' },
  { to: '/attendance', label: 'الحضور والتغطية', icon: Users, type: 'attendance' },
  { to: '/observations', label: 'الملاحظات والإجراءات', icon: ClipboardList, type: 'observation' },
  { to: '/facts', label: 'الوقائع التعاقدية', icon: Scale, type: 'fact', perm: 'facts.view' },
  { to: '/reports', label: 'التقارير', icon: BarChart3 },
];
const ADMIN_NAV: NavItem[] = [{ to: '/admin', label: 'الإدارة', icon: Settings, perm: 'admin.manage' }];
const ACCOUNT_NAV: NavItem = { to: '/account', label: 'حسابي وتليجرام', icon: UserCog };
const AUDIT_NAV: NavItem = { to: '/audit', label: 'سجل التدقيق', icon: History, perm: 'audit.view' };
const GUIDE_NAV: NavItem = { to: '/guide', label: 'دليل سريع', icon: HelpCircle };

interface TelegramStatusLite {
  configured: boolean;
  linked: unknown | null;
}

/** Shared with AccountPage (same query key), so linking/unlinking updates the sidebar hint. */
export function useTelegramLinked() {
  const q = useQuery({ queryKey: ['telegram-status'], queryFn: () => apiGet<TelegramStatusLite>('/telegram/status'), staleTime: 60_000 });
  return q.data ? !!q.data.linked : null;
}

function useVisibleNav() {
  const user = useUser();
  const { can } = useAuth();
  const typeOk = (t?: RecordType) => !t || user.scope.recordTypes.includes('*') || user.scope.recordTypes.includes(t);
  const hidden = (t?: RecordType) => user.role === 'executor' && (t === 'attendance' || t === 'deliverable');
  const ok = (n: NavItem) => typeOk(n.type) && !hidden(n.type) && (!n.perm || can(n.perm));
  return { main: NAV.filter(ok), admin: ADMIN_NAV.filter(ok), audit: ok(AUDIT_NAV) ? AUDIT_NAV : null };
}

function Sidebar({ onNavigate, onClose }: { onNavigate: () => void; onClose?: () => void }) {
  const user = useUser();
  const { main, admin, audit } = useVisibleNav();
  const linked = useTelegramLinked();
  const [sp] = useSearchParams();
  const site = sp.get('site');
  const unit = sp.get('unit');
  const link = (to: string) => {
    if (to === '/account' || to === '/guide') return to;
    const q = new URLSearchParams();
    if (site) q.set('site', site);
    if (unit) q.set('unit', unit);
    const s = q.toString();
    return s ? `${to}?${s}` : to;
  };
  const item = (n: NavItem, extra?: ReactNode) => (
    <li key={n.to}>
      <NavLink
        to={link(n.to)}
        end={n.to === '/'}
        onClick={onNavigate}
        className={({ isActive }) =>
          cx(
            'relative flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors transition-quick',
            isActive ? 'bg-primary-soft text-primary before:absolute before:inset-y-1 before:right-0 before:w-[3px] before:rounded-pill before:bg-primary' : 'text-muted hover:bg-surface-subtle hover:text-text',
          )
        }
      >
        <n.icon className="size-5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">{n.label}</span>
        {extra}
      </NavLink>
    </li>
  );
  const telegramHint =
    linked === null ? null : linked ? (
      <span className="flex items-center gap-1 text-xs text-success">
        <span className="size-2 rounded-pill bg-success" aria-hidden />
        مربوط
      </span>
    ) : (
      <span className="text-xs text-muted">غير مربوط</span>
    );
  return (
    <nav aria-label="التنقل الرئيسي" className="flex h-full flex-col">
      <div className="flex h-16 items-center gap-2 border-b border-border px-4">
        <img src="/logo.svg" alt="" aria-hidden className="size-9 shrink-0" />
        <span className="flex-1 text-lg font-bold text-primary">متابعة</span>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="إغلاق القائمة" title="إغلاق القائمة" className="min-[1100px]:hidden inline-flex size-10 items-center justify-center rounded-md text-muted hover:bg-surface-subtle hover:text-text">
            <X className="size-5" aria-hidden />
          </button>
        )}
      </div>
      <ul className="flex flex-1 flex-col gap-1 overflow-y-auto p-3">
        {main.map((n) => item(n))}
        <li role="separator" className="my-2 border-t border-border" />
        {admin.map((n) => item(n))}
        {item(ACCOUNT_NAV, telegramHint)}
        {audit && item(audit)}
        <li className="mt-auto pt-2">
          <ul>{item(GUIDE_NAV)}</ul>
        </li>
      </ul>
      <div className="flex items-center gap-3 border-t border-border p-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-pill bg-neutral-soft text-sm font-semibold" aria-hidden>
          {initials(user.name)}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{user.name}</p>
          <p className="truncate text-xs text-muted">{user.roleLabel}</p>
        </div>
      </div>
    </nav>
  );
}

function UserMenu() {
  const user = useUser();
  const { login, logout } = useAuth();
  const ref = useReference();
  const toast = useToast();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const demoUsers = useQuery({
    queryKey: ['demo-users'],
    queryFn: () => apiGet<{ id: number; name: string; role: Role; roleLabel: string }[]>('/auth/users'),
    enabled: open && switching,
  });
  useEffect(() => {
    if (!open) {
      setSwitching(false);
      return;
    }
    const onDoc = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const scopeText = user.scope.sites.includes('*') ? 'كل المواقع' : user.scope.sites.map((s) => ref.data?.sites.find((x) => x.id === s)?.name ?? s).join('، ');
  const menuItem = 'flex min-h-11 w-full items-center gap-2 rounded-sm px-2 py-2 text-right text-sm hover:bg-surface-subtle';
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`قائمة الحساب — ${user.name}، ${user.roleLabel}`}
        onClick={() => setOpen((o) => !o)}
        className="flex h-11 w-[220px] max-w-[60vw] items-center gap-2 rounded-md border border-border bg-surface px-2 text-right hover:bg-surface-subtle"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-pill bg-neutral-soft text-xs font-semibold" aria-hidden>
          {initials(user.name)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-semibold">{user.name}</span>
          <span className="block truncate text-xs text-muted">
            {user.roleLabel} · {scopeText}
          </span>
        </span>
        <ChevronDown className={cx('size-4 shrink-0 text-muted transition-transform transition-quick', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div role="menu" aria-label="قائمة الحساب" className="absolute left-0 z-50 mt-2 w-80 rounded-md border border-border bg-surface-raised p-2 shadow-[var(--shadow-2)] anim-fade">
          <div className="border-b border-border px-2 pb-2 text-xs text-muted">
            <p>
              الدور الحالي: <strong className="text-text">{user.roleLabel}</strong>
            </p>
            <p>النطاق: {scopeText}</p>
            {user.orgUnitId && <p>الوحدة: {ref.data?.units.find((u) => u.id === user.orgUnitId)?.path ?? '—'}</p>}
            <p>
              نطاق الوحدات:{' '}
              {user.scope.units.includes('*') ? 'كل الوحدات' : user.scope.units.map((id) => ref.data?.units.find((u) => String(u.id) === id)?.name ?? id).join('، ')}
            </p>
            {user.isDemo && <p className="mt-1 inline-block rounded-sm bg-warning-soft px-1.5 text-warning">حساب تجريبي</p>}
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              navigate('/account');
            }}
            className={cx(menuItem, 'mt-1')}
          >
            <UserCog className="size-4 text-muted" aria-hidden /> حسابي وتليجرام
          </button>
          <button type="button" role="menuitem" aria-expanded={switching} onClick={() => setSwitching((s) => !s)} className={menuItem}>
            <Users className="size-4 text-muted" aria-hidden />
            <span className="flex-1">تبديل المستخدم</span>
            <ChevronDown className={cx('size-4 text-muted transition-transform transition-quick', switching && 'rotate-180')} aria-hidden />
          </button>
          {switching && (
            <div className="mb-1 rounded-sm border border-border bg-surface-subtle p-1">
              <p className="px-2 py-1 text-xs text-muted">التبديل ينقلك إلى مستخدم تجريبي آخر بصلاحياته ونطاقه كما يحددها الخادم؛ لا يمنح صلاحيات إضافية.</p>
              {demoUsers.isLoading && <p className="px-2 py-2 text-xs text-muted">جارٍ التحميل…</p>}
              <ul className="max-h-64 overflow-y-auto">
                {demoUsers.data?.map((u) => (
                  <li key={u.id}>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={u.id === user.id}
                      onClick={async () => {
                        try {
                          const nu = await login(u.id);
                          setOpen(false);
                          navigate('/');
                          toast('info', `تم التبديل إلى ${nu.name} — ${ROLE_LABELS[nu.role]}`);
                        } catch (e) {
                          toast('error', e instanceof Error ? e.message : 'تعذر التبديل');
                        }
                      }}
                      className="flex min-h-11 w-full items-center justify-between gap-2 rounded-sm px-2 py-2 text-right text-sm hover:bg-surface disabled:bg-primary-soft disabled:text-primary"
                    >
                      <span className="truncate">{u.name}</span>
                      <span className="shrink-0 text-xs text-muted">{u.id === user.id ? 'الحالي' : u.roleLabel}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
            className="mt-1 flex min-h-11 w-full items-center gap-2 rounded-sm border-t border-border px-2 py-2 text-sm text-danger hover:bg-danger-soft"
          >
            <LogOut className="size-4 flip-rtl" aria-hidden /> تسجيل الخروج
          </button>
        </div>
      )}
    </div>
  );
}

function TopBar({ onMenu, menuOpen }: { onMenu: () => void; menuOpen: boolean }) {
  const user = useUser();
  const { can } = useAuth();
  const ref = useReference();
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const location = useLocation();
  const isDashboard = location.pathname === '/';
  const allowed = (ref.data?.sites ?? []).filter((s) => s.allowed);
  const allSites = user.scope.sites.includes('*');
  const site = sp.get('site') ?? '';
  const unit = sp.get('unit') ?? '';
  const units = (ref.data?.units ?? []).filter((u) => u.allowed);
  const allUnits = user.scope.units.includes('*');
  const period = sp.get('period') ?? (isDashboard ? 'this_month' : 'all');
  const alerts = useQuery({
    queryKey: ['alerts-count'],
    queryFn: () => apiGet<{ unread: number }>('/alerts', { state: 'unread' }),
    refetchInterval: 60_000,
  });
  const update = (k: string, v: string) => {
    const next = new URLSearchParams(sp);
    if (v) next.set(k, v);
    else next.delete(k);
    next.delete('page');
    next.delete('id');
    setSp(next);
  };
  const newTask = () => {
    const next = new URLSearchParams();
    if (site) next.set('site', site);
    if (unit) next.set('unit', unit);
    next.set('tab', 'task');
    next.set('new', '1');
    navigate(`/transactions?${next.toString()}`);
  };
  const unread = alerts.data?.unread ?? 0;
  const canTasks = can('records.assign') && (user.scope.recordTypes.includes('*') || user.scope.recordTypes.includes('transaction'));
  return (
    <header className="sticky top-0 z-30 flex min-h-16 flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-2 lg:px-8">
      <button
        type="button"
        className="inline-flex h-10 items-center gap-2 rounded-md border border-border px-3 text-sm font-medium hover:bg-surface-subtle min-[1100px]:hidden"
        aria-label="فتح القائمة"
        aria-expanded={menuOpen}
        aria-controls="app-sidebar"
        title="فتح القائمة"
        onClick={onMenu}
      >
        <Menu className="size-5" aria-hidden />
        القائمة
      </button>
      <Select aria-label="الموقع" title="الموقع" value={site} onChange={(e) => update('site', e.target.value)} className="w-[184px]" disabled={allowed.length <= 1}>
        {(allSites || allowed.length > 1) && <option value="">{allSites ? 'كل المواقع' : 'كل المواقع المصرح بها'}</option>}
        {allowed.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
      {units.length > 1 && (
        <Select aria-label="الوحدة التنظيمية" title={units.find((u) => String(u.id) === unit)?.path ?? 'الوحدة التنظيمية'} value={unit} onChange={(e) => update('unit', e.target.value)} className="w-[220px]">
          <option value="">{allUnits ? 'كل الوحدات' : 'كل الوحدات المصرح بها'}</option>
          {units.map((u) => (
            <option key={u.id} value={u.id}>
              {unitOptionLabel(u)}
            </option>
          ))}
        </Select>
      )}
      <Select aria-label="الفترة" title="الفترة" value={period} onChange={(e) => update('period', e.target.value === (isDashboard ? 'this_month' : 'all') ? '' : e.target.value)} className="w-[184px]">
        {PERIODS.map((p) => (
          <option key={p} value={p}>
            {PERIOD_LABELS[p]}
          </option>
        ))}
      </Select>
      <div className="flex-1" />
      <AssistantButton />
      {canTasks && (
        <button type="button" onClick={newTask} className="inline-flex h-10 items-center gap-2 rounded-md border border-primary bg-primary px-4 text-sm font-medium text-white transition-colors transition-quick hover:bg-primary-hover">
          <Plus className="size-4" aria-hidden /> مهمة جديدة
        </button>
      )}
      <Link
        to="/reports?tab=alerts"
        className="relative inline-flex size-10 items-center justify-center rounded-md text-muted hover:bg-surface-subtle hover:text-text"
        aria-label={unread ? `التنبيهات — ${unread} غير مقروء` : 'التنبيهات'}
        title={unread ? `التنبيهات — ${unread} غير مقروء` : 'التنبيهات'}
      >
        <Bell className="size-5" aria-hidden />
        {unread > 0 && (
          <span className="num absolute top-0.5 left-0.5 flex h-5 min-w-5 items-center justify-center rounded-pill bg-danger px-1 text-xs font-semibold text-white" aria-hidden>
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </Link>
      <UserMenu />
    </header>
  );
}

export function Shell() {
  const [drawer, setDrawer] = useState(false);
  const location = useLocation();
  // Close the drawer on navigation and with Escape.
  useEffect(() => setDrawer(false), [location.pathname]);
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawer(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawer]);
  return (
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:right-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">
        تخطي إلى المحتوى
      </a>
      {drawer && <div className="fixed inset-0 z-30 bg-text/30 min-[1100px]:hidden" onClick={() => setDrawer(false)} aria-hidden />}
      {/* ≥ 1100px: fixed labelled sidebar. Below: hidden until the «القائمة» button opens it as a labelled drawer. */}
      <aside
        id="app-sidebar"
        className={cx(
          'top-0 z-40 h-screen w-[248px] shrink-0 border-l border-border bg-surface',
          'min-[1100px]:sticky',
          drawer ? 'max-[1099px]:fixed max-[1099px]:right-0 max-[1099px]:shadow-[var(--shadow-drawer)] anim-drawer' : 'max-[1099px]:hidden',
        )}
      >
        <Sidebar onNavigate={() => setDrawer(false)} onClose={drawer ? () => setDrawer(false) : undefined} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={() => setDrawer((e) => !e)} menuOpen={drawer} />
        <main id="main" className="mx-auto w-full max-w-[1264px] flex-1 px-4 py-6 min-[900px]:px-5 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
