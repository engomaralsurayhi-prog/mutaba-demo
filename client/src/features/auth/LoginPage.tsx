import { useQuery } from '@tanstack/react-query';
import { LogIn, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import type { Role } from '@shared/domain';
import { apiGet } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { initials } from '../../lib/format';
import { ErrorState, FormError, LoadingRegion, Skeleton } from '../../components/ui';
import { PasswordForm } from './PasswordForm';

interface AuthConfig {
  mode: 'demo' | 'production';
  nafath: { configured: boolean };
  password?: boolean;
  idleMinutes: number;
}

interface DemoUser {
  id: number;
  name: string;
  role: Role;
  roleLabel: string;
  title: string | null;
  scope_sites: string[];
  is_demo: number;
}

/**
 * Prototype login: lists the seeded demo users (no passwords). Designed to be replaced by
 * real authentication without touching the rest of the client — it only calls /auth/login.
 */
export function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [pending, setPending] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const config = useQuery({ queryKey: ['auth-config'], queryFn: () => apiGet<AuthConfig>('/auth/config'), staleTime: Infinity });
  const demo = config.data?.mode === 'demo';
  const users = useQuery({ queryKey: ['demo-users'], queryFn: () => apiGet<DemoUser[]>('/auth/users'), enabled: demo });
  const from = (location.state as { from?: string } | null)?.from ?? '/';
  if (user) return <Navigate to={from} replace />;

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-lg border border-border bg-surface">
        <header className="border-b border-border px-6 py-5">
          <div className="flex items-center gap-3">
            <img src="/logo.svg" alt="" aria-hidden className="size-12 shrink-0" />
            <div>
              <h1 className="text-xl font-semibold">منصة «متابعة»</h1>
              <p className="text-sm text-muted">متابعة أعمال الإشراف والمخرجات التعاقدية — الطرف الأول</p>
            </div>
          </div>
        </header>
        <div className="px-6 py-5">
          {config.isLoading && (
            <LoadingRegion>
              <Skeleton className="h-24" />
            </LoadingRegion>
          )}
          {config.error && <ErrorState error={config.error} onRetry={() => config.refetch()} />}
          {config.data && !demo && (
            <div className="space-y-4">
              <h2 className="text-base font-semibold">تسجيل الدخول</h2>
              <p className="text-sm text-muted">الدخول بدعوة من مدير المنصة فقط: اسم الحساب وكلمة المرور ورمز تطبيق المصادقة. لا يوجد تسجيل ذاتي.</p>
              <PasswordForm onDone={() => navigate(from, { replace: true })} />
              <div className="flex items-center gap-3 text-xs text-muted" aria-hidden>
                <span className="h-px flex-1 bg-border" />
                أو
                <span className="h-px flex-1 bg-border" />
              </div>
              <button
                type="button"
                disabled={!config.data.nafath.configured}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-md bg-primary px-4 text-base font-semibold text-white transition-colors transition-quick hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ShieldCheck className="size-5" aria-hidden />
                الدخول عبر نفاذ
              </button>
              {!config.data.nafath.configured && (
                <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning" role="status">
                  الربط بنفاذ لم يُفعَّل بعد — يُفعَّل بعد استكمال تسجيل الجهة لدى مركز المعلومات الوطني واستلام بيانات الربط.
                </p>
              )}
              <p className="text-xs text-muted">
                تنتهي الجلسة تلقائياً بعد <span className="num">{config.data.idleMinutes}</span> دقيقة من عدم النشاط.
              </p>
            </div>
          )}
          {demo && (
            <>
          <h2 className="text-base font-semibold">اختر حساباً تجريبياً للدخول</h2>
            <p className="mt-1 text-sm text-muted">نسخة أولى تجريبية محلية — الحسابات والبيانات تجريبية، والصلاحيات والنطاق يفرضهما الخادم لكل حساب.</p>
            <div className="mt-4">
              <FormError error={error} />
            </div>
            {users.isLoading && (
              <LoadingRegion>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <Skeleton key={i} className="h-20" />
                  ))}
                </div>
              </LoadingRegion>
            )}
            {users.error && <ErrorState error={users.error} onRetry={() => users.refetch()} />}
            <ul className="mt-4 grid gap-3 sm:grid-cols-2">
              {users.data?.map((u) => (
                <li key={u.id}>
                  <button
                    type="button"
                    disabled={pending !== null}
                    onClick={async () => {
                      setPending(u.id);
                      setError(null);
                      try {
                        await login(u.id);
                        navigate(from, { replace: true });
                      } catch (e) {
                        setError(e);
                      } finally {
                        setPending(null);
                      }
                    }}
                    className="flex min-h-20 w-full items-start gap-3 rounded-md border border-border p-3 text-right transition-colors transition-quick hover:border-primary hover:bg-primary-soft disabled:opacity-60"
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-pill bg-neutral-soft text-sm font-semibold" aria-hidden>
                      {initials(u.name)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{u.name}</span>
                      <span className="block text-sm text-primary">{u.roleLabel}</span>
                      <span className="block text-xs text-muted">
                        النطاق: {u.scope_sites.includes('*') ? 'كل المواقع' : u.scope_sites.map((s) => `موقع ${s}`).join('، ')}
                        {u.is_demo ? ' · تجريبي' : ''}
                      </span>
                    </span>
                    <LogIn className="mt-1 size-4 shrink-0 text-muted flip-rtl" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
            <details className="mt-5 rounded-md border border-border p-3">
              <summary className="cursor-pointer text-sm font-medium">الدخول بحساب مدعو (كلمة مرور + تطبيق مصادقة)</summary>
              <div className="mt-3">
                <PasswordForm onDone={() => navigate(from, { replace: true })} />
              </div>
            </details>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
