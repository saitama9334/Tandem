import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Button, Input } from '@/components/ui';
import { useAuth } from './AuthProvider';
import { AuthLayout } from './AuthLayout';
import { GoogleSignInButton } from './GoogleSignInButton';
import { hasErrors, validateSignUp, type FieldErrors } from '@/lib/validation';
import { safeNextPath } from '@/lib/next';

type Values = { name: string; email: string; password: string };

export function SignUpPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user, status, signUp } = useAuth();
  const [values, setValues] = useState<Values>({ name: '', email: '', password: '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);

  const next = safeNextPath(searchParams.get('next'));
  const nextQuery = searchParams.get('next') ? `?next=${encodeURIComponent(searchParams.get('next') as string)}` : '';

  if (status === 'ready' && user) {
    return <Navigate to={next ?? (user.onboarding.completed ? '/app' : '/onboarding')} replace />;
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
    const nextErrors = validateSignUp(values);
    setErrors(nextErrors);
    if (hasErrors(nextErrors)) return;

    setSubmitting(true);
    const result = await signUp(values);
    setSubmitting(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    if (result.data.needsEmailConfirmation) {
      setPendingEmail(values.email.trim());
      return;
    }
    navigate(next ?? '/onboarding', { replace: true });
  }

  if (pendingEmail) {
    return (
      <AuthLayout
        title="Check your email"
        subtitle="Your account was created. Confirm your email address to finish signing in."
        footer={
          <>
            Already confirmed? <Link to={`/signin${nextQuery}`}>Sign in</Link>
          </>
        }
      >
        <Alert tone="info" className="auth__notice" title="Confirmation link sent">
          We sent a confirmation link to <strong>{pendingEmail}</strong>. Open it, then sign in. If you do not see
          it, check your spam folder.
        </Alert>
        <div className="auth__preview">
          <Link to={`/signin${nextQuery}`} className="ui-btn ui-btn--secondary ui-btn--lg ui-btn--block">
            <span className="ui-btn__label">Go to sign in</span>
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Start with a personal workspace. You can invite people to a project whenever you are ready."
      footer={
        <>
          Already have an account? <Link to={`/signin${nextQuery}`}>Sign in</Link>
        </>
      }
    >
      {next?.startsWith('/invite/') && (
        <Alert tone="info" className="auth__notice" title="You have a project invitation">
          Create an account, or sign in, to accept the invitation. The link stays active while you do this.
        </Alert>
      )}

      <GoogleSignInButton next={next} />

      <form className="auth__form auth__form--after-oauth" onSubmit={handleSubmit} noValidate>
        {formError && (
          <Alert tone="danger" title="Could not create the account">
            {formError}
          </Alert>
        )}

        <div className="auth__row">
          <Input
            label="Full name"
            autoComplete="name"
            placeholder="Alex Morgan"
            value={values.name}
            onChange={(event) => update('name', event.target.value)}
            error={errors.name}
          />
          <Input
            label="Email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={values.email}
            onChange={(event) => update('email', event.target.value)}
            error={errors.email}
          />
          <Input
            label="Password"
            type="password"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            hint="Use 8 characters or more."
            value={values.password}
            onChange={(event) => update('password', event.target.value)}
            error={errors.password}
          />
        </div>

        <Button type="submit" size="lg" block loading={submitting} className="auth__submit">
          Create account
        </Button>
      </form>
    </AuthLayout>
  );
}
