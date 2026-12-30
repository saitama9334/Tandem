import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Alert, Button, Input, Spinner } from '@/components/ui';
import { useAuth } from './AuthProvider';
import { AuthLayout } from './AuthLayout';

/**
 * Landing page for the password reset email.
 * Supabase turns the link into a short-lived recovery session. Without a
 * session, the link is invalid or expired, and the page says so.
 */
export function ResetPasswordPage() {
  const navigate = useNavigate();
  const { status, user, updatePassword, signOut } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (status === 'loading') {
    return (
      <div className="app-loading">
        <Spinner size={22} label="Checking the reset link" />
      </div>
    );
  }

  if (!user) {
    return (
      <AuthLayout
        title="This reset link is not valid"
        subtitle="The link is incomplete, has expired, or was already used."
        footer={
          <>
            Need help? <Link to="/signin">Back to sign in</Link>
          </>
        }
      >
        <Alert tone="warn" className="auth__notice" title="Request a new link">
          Password reset links expire after a short time and work only once. Request a new link to try again.
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <Link to="/forgot-password" className="ui-btn ui-btn--primary ui-btn--lg ui-btn--block">
            <span className="ui-btn__label">Request a new link</span>
          </Link>
        </div>
      </AuthLayout>
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const nextErrors: { password?: string; confirm?: string } = {};
    if (password.length < 8) nextErrors.password = 'Use at least 8 characters.';
    if (confirm !== password) nextErrors.confirm = 'The passwords do not match.';
    setErrors(nextErrors);
    if (nextErrors.password || nextErrors.confirm) return;

    setSubmitting(true);
    const result = await updatePassword(password);
    if (!result.ok) {
      setSubmitting(false);
      setFormError(result.error.message);
      return;
    }
    // End the recovery session so the user signs in with the new password.
    await signOut();
    navigate('/signin?reset=1', { replace: true });
  }

  return (
    <AuthLayout
      title="Choose a new password"
      subtitle={`You opened a reset link for ${user.email}. Set a new password, then sign in with it.`}
      footer={
        <>
          Changed your mind? <Link to="/signin">Back to sign in</Link>
        </>
      }
    >
      <form className="auth__form" onSubmit={handleSubmit} noValidate>
        {formError && (
          <Alert tone="danger" title="Password not changed">
            {formError}
          </Alert>
        )}

        <div className="auth__row">
          <Input
            label="New password"
            type="password"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            hint="Use 8 characters or more."
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              if (errors.password) setErrors((prev) => ({ ...prev, password: undefined }));
            }}
            error={errors.password}
          />
          <Input
            label="Confirm new password"
            type="password"
            autoComplete="new-password"
            placeholder="Type it again"
            value={confirm}
            onChange={(event) => {
              setConfirm(event.target.value);
              if (errors.confirm) setErrors((prev) => ({ ...prev, confirm: undefined }));
            }}
            error={errors.confirm}
          />
        </div>

        <Button type="submit" size="lg" block loading={submitting} className="auth__submit">
          Update password
        </Button>
      </form>
    </AuthLayout>
  );
}
