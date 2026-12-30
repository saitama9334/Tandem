import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Alert, Spinner, buttonClassName } from '@/components/ui';
import { AuthLayout } from '@/features/auth/AuthLayout';
import { useAuth } from '@/features/auth/AuthProvider';
import { teamService } from '@/services';
import type { InvitationStatus } from '@/types/models';
import { isUuid } from '@/lib/supabase';

interface TeamInviteView {
  status: InvitationStatus | 'error';
  teamId?: string;
  teamName?: string;
  email?: string;
  message?: string;
}

const recoveryCopy: Partial<Record<InvitationStatus, { tone: 'warn' | 'danger'; title: string; text: string }>> = {
  expired: {
    tone: 'warn',
    title: 'This invitation has expired',
    text: 'Team invitation links work for 7 days. Ask the team owner for a new link.',
  },
  revoked: {
    tone: 'danger',
    title: 'This invitation was revoked',
    text: 'The team owner cancelled this invitation. Ask them for a new link if you still need access.',
  },
  used: {
    tone: 'warn',
    title: 'This invitation was already used',
    text: 'Someone else accepted this link. Ask the team owner to send you your own invitation.',
  },
  declined: {
    tone: 'warn',
    title: 'This invitation was declined',
    text: 'This link was declined. Ask the team owner for a new invitation.',
  },
  not_found: {
    tone: 'danger',
    title: 'We could not find this invitation',
    text: 'Check that you opened the full link. If it still fails, ask the team owner for a new invitation.',
  },
};

/**
 * Team invitation route (/team-invite/:token).
 * The browser sends only the token. The database checks sign-in, expiry,
 * revocation, decline, reuse and the optional email match. The visitor must
 * choose Accept or Decline; opening the link does not join the team by itself.
 */
export function TeamInvitePage() {
  const { token } = useParams<{ token: string }>();
  const { status: authStatus, user, signOut } = useAuth();

  const [view, setView] = useState<TeamInviteView | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<'accept' | 'decline' | 'signout' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const userId = user?.id ?? null;

  useEffect(() => {
    if (authStatus === 'loading') return;
    let active = true;
    setLoading(true);
    setActionError(null);

    async function run() {
      const result =
        !token || !isUuid(token)
          ? { ok: true as const, data: { status: 'not_found' as InvitationStatus } }
          : await teamService.previewInvitation(token);
      if (!active) return;
      setLoading(false);
      if (result.ok) {
        setView({
          status: result.data.status,
          teamId: result.data.teamId,
          teamName: result.data.teamName,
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

  async function handleAccept() {
    if (!token) return;
    setBusy('accept');
    setActionError(null);
    const result = await teamService.acceptInvitation(token);
    setBusy(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    setView({
      status: result.data.status,
      teamId: result.data.teamId,
      teamName: result.data.teamName ?? view?.teamName,
      email: result.data.email,
    });
  }

  async function handleDecline() {
    if (!token) return;
    setBusy('decline');
    setActionError(null);
    const result = await teamService.declineInvitation(token);
    setBusy(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    setView({
      status: result.data.status,
      teamName: result.data.teamName ?? view?.teamName,
      email: result.data.email,
    });
  }

  async function handleSignOut() {
    setBusy('signout');
    await signOut();
    setBusy(null);
  }

  if (loading || !view) {
    return (
      <div className="app-loading">
        <Spinner size={22} label="Checking the invitation" />
      </div>
    );
  }

  const invitePath = `/team-invite/${token ?? ''}`;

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

  // ---------- Signed in: joined the team ----------

  if (user && (view.status === 'accepted' || view.status === 'already_member' || view.status === 'member')) {
    const teamName = view.teamName ?? 'this team';
    const target = view.teamId ? `/app/teams/${view.teamId}` : '/app/teams';
    const needsOnboarding = !user.onboarding.completed;
    const primaryTo = needsOnboarding ? `/onboarding?next=${encodeURIComponent(target)}` : target;
    return (
      <AuthLayout
        title={`You are now in ${teamName}`}
        subtitle={
          view.status === 'accepted'
            ? 'The invitation was accepted. The team is part of your workspace.'
            : 'You are already a member of this team.'
        }
        footer={
          <>
            Want to use a different account?{' '}
            <button
              type="button"
              className="auth__inline-link"
              style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', font: 'inherit' }}
              disabled={busy !== null}
              onClick={() => void handleSignOut()}
            >
              Sign out
            </button>
          </>
        }
      >
        <Alert tone="success" className="auth__notice" title="Team membership active">
          Team membership does not open the team's projects. The project owner adds people to each project
          separately, or invites them to the project.
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <Link to={primaryTo} className={buttonClassName('primary', 'lg', 'ui-btn--block')}>
            <span className="ui-btn__label">{needsOnboarding ? 'Continue' : 'Open team'}</span>
          </Link>
          <Link to="/app/teams" className={buttonClassName('ghost', 'lg', 'ui-btn--block')}>
            <span className="ui-btn__label">All teams</span>
          </Link>
        </div>
      </AuthLayout>
    );
  }

  // ---------- Signed in: declined ----------

  if (user && view.status === 'declined') {
    return (
      <AuthLayout
        title="Invitation declined"
        subtitle="You did not join this team. The link cannot be used again."
        footer={
          <>
            <Link to="/">Back to home</Link>
          </>
        }
      >
        <Alert tone="info" className="auth__notice" title="No team access was added">
          If you change your mind, ask the team owner for a new invitation.
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <Link to="/app" className={buttonClassName('secondary', 'lg', 'ui-btn--block')}>
            <span className="ui-btn__label">Go to dashboard</span>
          </Link>
        </div>
      </AuthLayout>
    );
  }

  // ---------- Signed in: wrong email ----------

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
          the team owner for a new invitation.
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <button
            type="button"
            className={buttonClassName('primary', 'lg', 'ui-btn--block')}
            disabled={busy !== null}
            onClick={() => void handleSignOut()}
          >
            <span className="ui-btn__label">{busy === 'signout' ? 'Signing out…' : 'Sign out'}</span>
          </button>
        </div>
      </AuthLayout>
    );
  }

  // ---------- Signed in: valid invitation, wait for choice ----------

  if (user && view.status === 'valid') {
    const teamName = view.teamName ?? 'a team';
    return (
      <AuthLayout
        title={`Join ${teamName}?`}
        subtitle="Accept to become a team member, or decline to close this invitation."
        footer={
          <>
            Signed in as {user.email}.{' '}
            <button
              type="button"
              className="auth__inline-link"
              style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', font: 'inherit' }}
              disabled={busy !== null}
              onClick={() => void handleSignOut()}
            >
              Sign out
            </button>
          </>
        }
      >
        {actionError && (
          <Alert tone="danger" className="auth__notice" title="The action did not go through">
            {actionError}
          </Alert>
        )}
        <Alert tone="info" className="auth__notice" title="Team membership and project access are separate">
          Joining the team lets you see the team and its member list. It does not open the team's projects. A
          project owner adds project members separately.
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <button
            type="button"
            className={buttonClassName('primary', 'lg', 'ui-btn--block')}
            disabled={busy !== null}
            onClick={() => void handleAccept()}
          >
            <span className="ui-btn__label">{busy === 'accept' ? 'Accepting…' : 'Accept invitation'}</span>
          </button>
          <button
            type="button"
            className={buttonClassName('secondary', 'lg', 'ui-btn--block')}
            disabled={busy !== null}
            onClick={() => void handleDecline()}
          >
            <span className="ui-btn__label">{busy === 'decline' ? 'Declining…' : 'Decline'}</span>
          </button>
          <Link to="/app" className={buttonClassName('ghost', 'lg', 'ui-btn--block')}>
            <span className="ui-btn__label">Not now</span>
          </Link>
        </div>
      </AuthLayout>
    );
  }

  // ---------- Signed in: unusable link ----------

  if (user) {
    const copy = recoveryCopy[view.status] ?? recoveryCopy.not_found!;
    return (
      <AuthLayout title={copy.title} subtitle="No team access was granted." footer={<><Link to="/">Back to home</Link></>}>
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
    const teamName = view.teamName ?? 'a team';
    return (
      <AuthLayout
        title={`You have been invited to ${teamName}`}
        subtitle="Sign in or create an account to accept or decline. The invitation stays active while you do this."
        footer={
          <>
            <Link to="/">Back to home</Link>
          </>
        }
      >
        <Alert tone="info" className="auth__notice" title="Next step: accept or decline">
          Use the same email address the invitation was sent to, if it was addressed to one. The server checks the
          invitation again when you answer.
        </Alert>
        <div className="auth__preview" style={{ marginTop: 20 }}>
          <Link
            to={`/signin?next=${encodeURIComponent(invitePath)}`}
            className={buttonClassName('primary', 'lg', 'ui-btn--block')}
          >
            <span className="ui-btn__label">Sign in to continue</span>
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

  const copy = recoveryCopy[view.status] ?? recoveryCopy.not_found!;
  return (
    <AuthLayout
      title={copy.title}
      subtitle="This link cannot be used to join a team."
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
