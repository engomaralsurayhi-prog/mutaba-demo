import { useQuery } from '@tanstack/react-query';
import { LogIn } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import type { Role } from '@shared/domain';
import { apiGet } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { initials } from '../../lib/format';
import { ErrorState, FormError, LoadingRegion, Skeleton } from '../../components/ui';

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
  const users = useQuery({ queryKey: ['demo-users'], queryFn: () => apiGet<DemoUser[]>('/auth/users') });
  const from = (location.state as { from?: string } | null)?.from ?? '/';
  if (user) return <Navigate to={from} replace />;

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-lg border border-border bg-surface">
        <header className="border-b border-border px-6 py-5">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-md bg-primary text-lg font-bold text-white" aria-hidden>
              م
            </span>
            <div>
              <h1 className="text-xl font-semibold">منصة «متابعة»</h1>
              <p className="text-sm text-muted">متابعة أعمال الإشراف والمخرجات التعاقدية — الطرف الأول</p>
            </div>
          </div>
        </header>
        <div className="px-6 py-5">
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
                      النطاق: {u.scope_sites.includes('*') ? 'كل المواقع' : u.scope_sites.map((s) => `مسجد ${s}`).join('، ')}
                      {u.is_demo ? ' · تجريبي' : ''}
                    </span>
                  </span>
                  <LogIn className="mt-1 size-4 shrink-0 text-muted flip-rtl" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </main>
  );
}
