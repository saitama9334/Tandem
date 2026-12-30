import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Alert, Button, Input } from '@/components/ui';
import { useAuth } from './AuthProvider';
import { AuthLayout } from './AuthLayout';
import { isValidEmail } from '@/lib/validation';

/** Password recovery: asks Supabase Auth to email a reset link. */
export function ForgotPasswordPage() {
  const { user, status, requestPasswordReset } = useAuth();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (status === 'ready' && user) {
    return <Navigate to={user.onboarding.completed ? '/app' : '/onboarding'} replace />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSentTo(null);
    if (!isValidEmail(email)) {
      setError('Enter a valid email address.');
      return;
    }
    setError(undefined);
    setSubmitting(true);
    const result = await requestPasswordReset(email);
    setSubmitting(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    setSentTo(email.trim());
  }

  return (
    <AuthLayout
      title="Reset your password"
      subtitle="Enter the email linked to your account and we will send you a reset link."
      footer={
        <>
          Remembered it? <Link to="/signin">Back to sign in</Link>
        </>
      }
    >
      <form className="auth__form" onSubmit={handleSubmit} noValidate>
        {sentTo && (
          <Alert tone="success" title="Check your inbox">
            If an account exists for <strong>{sentTo}</strong>, a reset link is on its way. Open the link to set a
            new password. The link works once and expires after a short time.
          </Alert>
        )}
        {formError && (
          <Alert tone="danger" title="Could not send the reset link">
            {formError}
          </Alert>
        )}

        <Input
          label="Email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            if (error) setError(undefined);
            if (sentTo) setSentTo(null);
          }}
          error={error}
        />

        <Button type="submit" size="lg" block loading={submitting} className="auth__submit">
          Send reset link
        </Button>
      </form>
    </AuthLayout>
  );
}
