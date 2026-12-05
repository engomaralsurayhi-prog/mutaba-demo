import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { LoadingRegion, Skeleton } from './components/ui';
import { AdminPage } from './features/admin/AdminPage';
import { AuditPage } from './features/admin/AuditPage';
import { AttendancePage } from './features/attendance/AttendancePage';
import { InvitePage } from './features/auth/InvitePage';
import { LoginPage } from './features/auth/LoginPage';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { DeliverablesPage } from './features/deliverables/DeliverablesPage';
import { FactsPage } from './features/facts/FactsPage';
import { ObservationsPage } from './features/observations/ObservationsPage';
import { ReportsPage } from './features/reports/ReportsPage';
import { TransactionsPage } from './features/transactions/TransactionsPage';
import { AccountPage } from './features/account/AccountPage';
import { GuidePage } from './features/guide/GuidePage';
import { Shell } from './layout/Shell';
import { useAuth } from './lib/auth';

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <LoadingRegion>
        <div className="flex min-h-screen items-center justify-center">
          <Skeleton className="h-6 w-40" />
        </div>
      </LoadingRegion>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <>{children}</>;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/invite" element={<InvitePage />} />
      <Route
        element={
          <RequireAuth>
            <Shell />
          </RequireAuth>
        }
      >
        <Route index element={<DashboardPage />} />
        <Route path="transactions" element={<TransactionsPage />} />
        <Route path="deliverables" element={<DeliverablesPage />} />
        <Route path="attendance" element={<AttendancePage />} />
        <Route path="observations" element={<ObservationsPage />} />
        <Route path="facts" element={<FactsPage />} />
        <Route path="reports" element={<ReportsPage />} />
        <Route path="admin" element={<AdminPage />} />
        <Route path="audit" element={<AuditPage />} />
        <Route path="account" element={<AccountPage />} />
        <Route path="guide" element={<GuidePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
