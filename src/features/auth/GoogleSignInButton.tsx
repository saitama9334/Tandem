import { useState } from 'react';
import { Alert, Button } from '@/components/ui';
import { useAuth } from './AuthProvider';

function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.4-11.3-8l-6.5 5C9.6 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}

interface GoogleSignInButtonProps {
  /** Internal page to open after the redirect returns, for example an invitation. */
  next: string | null;
}

/**
 * Starts Google sign-in through Supabase Auth. The browser leaves for Google
 * and returns to /auth/callback. Nothing here decides whether the user is
 * signed in; the callback waits for the real session from Supabase.
 */
export function GoogleSignInButton({ next }: GoogleSignInButtonProps) {
  const { signInWithGoogle } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setError(null);
    setLoading(true);
    const result = await signInWithGoogle(next);
    if (!result.ok) {
      setLoading(false);
      setError(result.error.message);
    }
    // On success the browser redirects to Google, so the button stays in its loading state.
  }

  return (
    <div className="auth__oauth">
      {error && (
        <Alert tone="danger" title="Could not start Google sign-in">
          {error}
        </Alert>
      )}
      <Button
        variant="secondary"
        size="lg"
        block
        loading={loading}
        iconLeft={<GoogleMark />}
        onClick={handleClick}
        data-testid="google-signin"
      >
        Continue with Google
      </Button>
      <div className="auth__divider">or use your email</div>
    </div>
  );
}
