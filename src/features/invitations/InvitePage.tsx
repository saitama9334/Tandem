import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Alert, Spinner, buttonClassName } from '@/components/ui';
import { AuthLayout } from '@/features/auth/AuthLayout';
import { useAuth } from '@/features/auth/AuthProvider';
import { invitationService } from '@/services';
import type { InvitationStatus } from '@/types/models';
import { isUuid } from '@/lib/supabase';

interface InviteView {
  status: InvitationStatus | 'error';
  projectId?: string;
  projectName?: string;
  email?: string;
  message?: string;
}

const recoveryCopy: Partial<Record<InvitationStatus, { tone: 'warn' | 'danger'; title: string; text: string }>> = {
  expired: {
    tone: 'warn',
    title: 'This invitation has expired',
    text: 'Invitation links work for a limited time. Ask the project owner for a new link.',
  },
  revoked: {
    tone: 'danger',
    title: 'This invitation was revoked',
    text: 'The project owner cancelled this invitation. Ask them for a new link if you still need access.',
  },
  used: {
    tone: 'warn',
    title: 'This invitation was already used',
    text: 'Someone else accepted this link. Ask the project owner to send you your own invitation.',
  },
  not_found: {
    tone: 'danger',
    title: 'We could not find this invitation',
    text: 'Check that you opened the full link. If it still fails, ask the project owner for a new invitation.',
  },
};

/**
 * Invitation entry route (/invite/:token).
 *
 * Visitors see whether the link is valid. Signed-in users accept it here.
 * The browser sends only the token; expiry, revocation, reuse and email
 * checks are decided by the database function, not by this page.
 */
export function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const { status: authStatus, user, signOut } = useAuth();

  const [view, setView] = useState<InviteView | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [signingOut, setSigningOut] = useState(false);

  const userId = user?.id ?? null;

  useEffect(() => {
    if (authStatus === 'loading') return;
    let active = true;
    setLoading(true);

    async function run() {
      const result =
        !token || !isUuid(token)
          ? { ok: true as const, data: { status: 'not_found' as InvitationStatus } }
          : userId
            ? await invitationService.accept(token)
            : await invitationService.preview(token);
      if (!active) return;
      setLoading(false);
      if (result.ok) {
        setView({
          status: result.data.status,
          projectId: result.data.projectId,
          projectName: result.data.projectName,
          email: result.data.email,
        });
      } else {
        setView({ status: 'error', message: result.error.message });
      }
    }

    void run();
    return () => {
      active = false;
    };
  }, [authStatus, userId, token, attempt]);

  const retry = useCallback(() => {
    setView(null);
    setAttempt((value) => value + 1);
  }, []);

  if (loading || !view) {
    return (
      <div className="app-loading">
        <Spinner size={22} label="Checking the invitation" />
      </div>
    );
  }

  const invitePath = `/invite/${token ?? ''}`;

  if (view.status === 'error') {
    return (
      <AuthLayout
        title="The invitation could not be checked"
        subtitle="The server did not answer. Nothing was changed."
        footer={
          <>
            <Link to="/">Back to home</Link>
          </>
        }
      >
        <Alert tone="danger" className="auth__notice" title="Connection problem">
          {view.message ?? 'Try again in a moment.'}
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <button type="button" className={buttonClassName('secondary', 'lg', 'ui-btn--block')} onClick={retry}>
            <span className="ui-btn__label">Try again</span>
          </button>
        </div>
      </AuthLayout>
    );
  }

  // ---------- Signed-in user: invitation already handled ----------

  if (user && (view.status === 'accepted' || view.status === 'already_member' || view.status === 'member')) {
    const projectName = view.projectName ?? 'this project';
    const projectId = view.projectId;
    const needsOnboarding = !user.onboarding.completed && Boolean(projectId);
    const projectTarget = projectId ? `/app/projects/${projectId}` : '/app/projects';
    const primaryTo = needsOnboarding
      ? `/onboarding?next=${encodeURIComponent(projectTarget)}&invited=1`
      : projectTarget;

    return (
      <AuthLayout
        title={`You have access to ${projectName}`}
        subtitle={
          view.status === 'accepted'
            ? 'The invitation was accepted. The project is now in your workspace.'
            : 'You are already a member of this project.'
        }
        footer={
          <>
            Want to use a different account?{' '}
            <button
              type="button"
              className="auth__inline-link"
              style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', font: 'inherit' }}
              disabled={signingOut}
              onClick={async () => {
                setSigningOut(true);
                await signOut();
              }}
            >
              Sign out
            </button>
          </>
        }
      >
        <Alert tone="success" className="auth__notice" title="Invitation accepted">
          {needsOnboarding
            ? 'Next is a short workspace setup. You can skip it and open the project right away.'
            : 'Open the project to see its files. Editing arrives in a later phase.'}
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <Link to={primaryTo} className={buttonClassName('primary', 'lg', 'ui-btn--block')}>
            <span className="ui-btn__label">{needsOnboarding ? 'Continue' : 'Open project'}</span>
          </Link>
          <Link to="/app" className={buttonClassName('ghost', 'lg', 'ui-btn--block')}>
            <span className="ui-btn__label">Go to dashboard</span>
          </Link>
        </div>
      </AuthLayout>
    );
  }

  if (user && view.status === 'email_mismatch') {
    return (
      <AuthLayout
        title="This invitation is for a different email"
        subtitle={`This invitation was sent to ${view.email ?? 'another address'}. You are signed in as ${user.email}.`}
        footer={
          <>
            Need help? <Link to="/">Back to home</Link>
          </>
        }
      >
        <Alert tone="warn" className="auth__notice" title="Sign in with the invited account">
          Sign out, then sign in with {view.email ?? 'the invited email address'} and open this link again, or ask
          the project owner for a new invitation.
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <button
            type="button"
            className={buttonClassName('primary', 'lg', 'ui-btn--block')}
            disabled={signingOut}
            onClick={async () => {
              setSigningOut(true);
              await signOut();
            }}
          >
            <span className="ui-btn__label">{signingOut ? 'Signing out…' : 'Sign out'}</span>
          </button>
        </div>
      </AuthLayout>
    );
  }

  // ---------- Invalid invitation for a signed-in user ----------

  if (user) {
    const copy = recoveryCopy[view.status] ?? recoveryCopy.not_found!;
    return (
      <AuthLayout
        title={copy.title}
        subtitle="No access was granted."
        footer={
          <>
            <Link to="/">Back to home</Link>
          </>
        }
      >
        <Alert tone={copy.tone} className="auth__notice" title="This link cannot be used">
          {copy.text}
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <Link to="/app" className={buttonClassName('secondary', 'lg', 'ui-btn--block')}>
            <span className="ui-btn__label">Go to dashboard</span>
          </Link>
        </div>
      </AuthLayout>
    );
  }

  // ---------- Visitor who is not signed in ----------

  if (view.status === 'valid') {
    const projectName = view.projectName ?? 'a project';
    return (
      <AuthLayout
        title={`You have been invited to ${projectName}`}
        subtitle="Sign in or create an account to accept. The invitation stays active while you do this."
        footer={
          <>
            <Link to="/">Back to home</Link>
          </>
        }
      >
        <Alert tone="info" className="auth__notice" title="Accept the invitation">
          Use the same email address the invitation was sent to, if it was addressed to one. The server checks the
          invitation again when you accept it.
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <Link
            to={`/signin?next=${encodeURIComponent(invitePath)}`}
            className={buttonClassName('primary', 'lg', 'ui-btn--block')}
          >
            <span className="ui-btn__label">Sign in to accept</span>
          </Link>
          <Link
            to={`/signup?next=${encodeURIComponent(invitePath)}`}
            className={buttonClassName('secondary', 'lg', 'ui-btn--block')}
          >
            <span className="ui-btn__label">Create an account</span>
          </Link>
        </div>
      </AuthLayout>
    );
  }

  if (view.status === 'member' || view.status === 'accepted' || view.status === 'already_member') {
    // Server says the token is spent, and the visitor is not signed in.
    const copy = recoveryCopy.used!;
    return (
      <AuthLayout title={copy.title} subtitle="Sign in with the account that accepted it.">
        <Alert tone={copy.tone} className="auth__notice" title="This link cannot be used">
          {copy.text}
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <Link to="/signin" className={buttonClassName('secondary', 'lg', 'ui-btn--block')}>
            <span className="ui-btn__label">Sign in</span>
          </Link>
        </div>
      </AuthLayout>
    );
  }

  const copy = recoveryCopy[view.status] ?? recoveryCopy.not_found!;
  return (
    <AuthLayout
      title={copy.title}
      subtitle="This link cannot be used to join a project."
      footer={
        <>
          <Link to="/">Back to home</Link>
        </>
      }
    >
      <Alert tone={copy.tone} className="auth__notice" title="Ask for a new invitation">
        {copy.text}
      </Alert>
      <div className="auth__preview" style={{ marginTop: 20 }}>
        <Link to="/signin" className={buttonClassName('secondary', 'lg', 'ui-btn--block')}>
          <span className="ui-btn__label">Go to sign in</span>
        </Link>
      </div>
    </AuthLayout>
  );
}
