import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, type ReactNode } from 'react';
import type { Permission, SessionUser } from '@shared/domain';
import { ApiError, apiGet, apiSend } from './api';

interface AuthState {
  user: SessionUser | null;
  loading: boolean;
  login: (userId: number) => Promise<SessionUser>;
  /** Stores a session the server just opened (password sign-in, accepted invitation). */
  signedIn: (u: SessionUser) => void;
  logout: () => Promise<void>;
  can: (p: Permission) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await apiGet<SessionUser>('/auth/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
    retry: false,
  });

  useEffect(() => {
    const onUnauthorized = () => qc.setQueryData(['me'], null);
    window.addEventListener('mutaba:unauthorized', onUnauthorized);
    return () => window.removeEventListener('mutaba:unauthorized', onUnauthorized);
  }, [qc]);

  const login = useCallback(
    async (userId: number) => {
      const u = await apiSend<SessionUser>('POST', '/auth/login', { userId });
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
      qc.setQueryData(['me'], u);
      return u;
    },
    [qc],
  );

  const signedIn = useCallback(
    (u: SessionUser) => {
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
      qc.setQueryData(['me'], u);
    },
    [qc],
  );

  const logout = useCallback(async () => {
    await apiSend('POST', '/auth/logout');
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    qc.setQueryData(['me'], null);
  }, [qc]);

  const user = me.data ?? null;
  const can = useCallback((p: Permission) => !!user?.permissions.includes(p), [user]);

  return <AuthContext.Provider value={{ user, loading: me.isLoading, login, signedIn, logout, can }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('AuthProvider missing');
  return ctx;
}

/** Use inside authenticated routes only. */
export function useUser(): SessionUser {
  const { user } = useAuth();
  if (!user) throw new Error('not authenticated');
  return user;
}
