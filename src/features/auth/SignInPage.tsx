import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Button } from '@/components/ui';
import { useAuth } from './AuthProvider';
import { AuthLayout } from './AuthLayout';
import { GoogleSignInButton } from './GoogleSignInButton';
import { hasErrors, validateSignIn, type FieldErrors } from '@/lib/validation';
import { safeNextPath } from '@/lib/next';

type Values = { email: string; password: string };

function signInTarget(user: { onboarding: { completed: boolean } }, next: string | null): string {
  if (next) return next;
  return user.onboarding.completed ? '/app' : '/onboarding';
}

export function SignInPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user, status, sessionExpired, signIn } = useAuth();
  const [values, setValues] = useState<Values>({ email: '', password: '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const next = safeNextPath(searchParams.get('next')) ?? safeNextPath((location.state as { from?: string } | null)?.from);
  const nextQuery = searchParams.get('next') ? `?next=${encodeURIComponent(searchParams.get('next') as string)}` : '';
  const passwordReset = searchParams.get('reset') === '1';

  if (status === 'ready' && user) {
    return <Navigate to={signInTarget(user, next)} replace />;
  }

  function update(field: keyof Values, value: string) {
    setValues((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const nextErrors = { ...prev };
      delete nextErrors[field];
      return nextErrors;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const nextErrors = validateSignIn(values);
    setErrors(nextErrors);
    if (hasErrors(nextErrors)) return;

    setSubmitting(true);
    const result = await signIn(values);
    setSubmitting(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    navigate(signInTarget(result.data, next), { replace: true });
  }

  return (
    <AuthLayout
      title="Welcome back"
      subtitle="Sign in to open your workspace and continue building."
      footer={
        <>
          New to Tandem? <Link to={`/signup${nextQuery}`}>Create an account</Link>
        </>
      }
    >
      {passwordReset && (
        <Alert tone="success" className="auth__notice" title="Password updated">
          Your password was changed. Sign in with your new password.
        </Alert>
      )}
      {!passwordReset && sessionExpired && (
        <Alert tone="warn" className="auth__notice" title="Your session ended">
          Sign in again to continue. You were signed out for security.
        </Alert>
      )}
      {next?.startsWith('/invite/') && (
        <Alert tone="info" className="auth__notice" title="You have a project invitation">
          Sign in to accept it. If you use a different account, sign in with the account that received the
          invitation.
        </Alert>
      )}

      <GoogleSignInButton next={next} />

      <form className="auth__form auth__form--after-oauth" onSubmit={handleSubmit} noValidate>
        {formError && (
          <Alert tone="danger" title="Could not sign in">
            {formError}
          </Alert>
        )}

        <div className="auth__row">
          <div className="ui-field">
            <label className="ui-field__label" htmlFor="signin-email">
              Email
            </label>
            <input
              id="signin-email"
              className="ui-input"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={values.email}
              onChange={(event) => update('email', event.target.value)}
              aria-invalid={errors.email ? true : undefined}
              aria-describedby={errors.email ? 'signin-email-error' : undefined}
            />
            {errors.email && (
              <p className="ui-field__error" id="signin-email-error" role="alert">
                {errors.email}
              </p>
            )}
          </div>

          <div className="ui-field">
            <div className="auth__label-row">
              <label className="ui-field__label" htmlFor="signin-password">
                Password
              </label>
              <Link to="/forgot-password" className="auth__inline-link">
                Forgot password?
              </Link>
            </div>
            <input
              id="signin-password"
              className="ui-input"
              type="password"
              autoComplete="current-password"
              placeholder="Your password"
              value={values.password}
              onChange={(event) => update('password', event.target.value)}
              aria-invalid={errors.password ? true : undefined}
              aria-describedby={errors.password ? 'signin-password-error' : undefined}
            />
            {errors.password && (
              <p className="ui-field__error" id="signin-password-error" role="alert">
                {errors.password}
              </p>
            )}
          </div>
        </div>

        <Button type="submit" size="lg" block loading={submitting} className="auth__submit">
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}
