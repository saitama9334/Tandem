import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Alert, Spinner, buttonClassName } from '@/components/ui';
import { AuthLayout } from './AuthLayout';
import { useAuth } from './AuthProvider';
import { clearOAuthNext, readOAuthNext } from '@/lib/next';

/**
 * Landing point after Google sign-in (/auth/callback).
 *
 * Supabase turns the response into a real session before AuthProvider
 * reports a user. This page only waits for that session, then routes the
 * user: back to an invitation they came from, to onboarding when new, or
 * to the dashboard when returning.
 */
export function OAuthCallbackPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { status, user } = useAuth();
  const [next] = useState(() => readOAuthNext());
  const [timedOut, setTimedOut] = useState(false);

  const params = new URLSearchParams(location.search);
  const providerError = params.get('error');
  const providerDescription = params.get('error_description');

  useEffect(() => {
    if (status !== 'ready' || !user) return;
    clearOAuthNext();
    navigate(next ?? (user.onboarding.completed ? '/app' : '/onboarding'), { replace: true });
  }, [status, user, next, navigate]);

  useEffect(() => {
    if (status !== 'ready' || user || providerError) return;
    const timer = window.setTimeout(() => setTimedOut(true), 6000);
    return () => window.clearTimeout(timer);
  }, [status, user, providerError]);

  const failed = Boolean(providerError) || timedOut;

  if (failed) {
    const detail = (providerDescription ?? '').toLowerCase();
    const cancelled = providerError === 'access_denied' || detail.includes('access_denied') || detail.includes('cancel');
    return (
      <AuthLayout
        title={cancelled ? 'Google sign-in was cancelled' : 'Google sign-in did not finish'}
        subtitle="No account was created or changed."
        footer={
          <>
            Need another way in? <Link to="/signin">Sign in with email</Link>
          </>
        }
      >
        <Alert tone="warn" className="auth__notice" title={cancelled ? 'Nothing happened' : 'Try again'}>
          {cancelled
            ? 'Google sign-in was closed before it finished. You can try again or use your email and password.'
            : 'The sign-in response was not complete. Go back and try again. If this keeps happening, check that this app URL is allowed in Supabase Authentication settings.'}
        </Alert>
        {providerDescription && !cancelled && (
          <p className="auth__preview-note" style={{ marginTop: 12, overflowWrap: 'anywhere' }}>
            {providerDescription}
          </p>
        )}
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <Link
            to={next ? `/signin?next=${encodeURIComponent(next)}` : '/signin'}
            className={buttonClassName('primary', 'lg', 'ui-btn--block')}
          >
            <span className="ui-btn__label">Back to sign in</span>
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <div className="app-loading">
      <Spinner size={22} label="Finishing Google sign-in" />
    </div>
  );
}
