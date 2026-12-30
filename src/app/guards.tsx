import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/AuthProvider';
import { Spinner } from '@/components/ui';
import { safeNextPath } from '@/lib/next';

function SessionLoading() {
  return (
    <div className="app-loading">
      <Spinner size={22} label="Loading session" />
    </div>
  );
}

/** Requires a signed-in account. Sends visitors to sign in and keeps the target path. */
export function RequireSession() {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <SessionLoading />;
  if (!user) {
    return <Navigate to="/signin" replace state={{ from: location.pathname + location.search }} />;
  }
  return <Outlet />;
}

/** Requires a signed-in account that has finished or skipped onboarding. */
export function RequireOnboarded() {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <SessionLoading />;
  if (!user) {
    return <Navigate to="/signin" replace state={{ from: location.pathname + location.search }} />;
  }
  if (!user.onboarding.completed) {
    const next = location.pathname + location.search;
    return <Navigate to={`/onboarding?next=${encodeURIComponent(next)}`} replace />;
  }
  return <Outlet />;
}

/** Onboarding is only available before it is completed. */
export function RequireOnboardingPending() {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <SessionLoading />;
  if (!user) {
    return <Navigate to="/signin" replace state={{ from: location.pathname + location.search }} />;
  }
  if (user.onboarding.completed) {
    const next = safeNextPath(new URLSearchParams(location.search).get('next'));
    return <Navigate to={next ?? '/app'} replace />;
  }
  return <Outlet />;
}
