import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Copy, Check, FolderOpen, PencilLine, Plus, Trash2, UserMinus, UsersRound } from 'lucide-react';
import type { Team } from '@/types/models';
import { teamService } from '@/services';
import { useAuth } from '@/features/auth/AuthProvider';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  Skeleton,
  Textarea,
  buttonClassName,
} from '@/components/ui';
import { PageHeader } from '@/components/layout/PageHeader';
import { formatDate, formatRelativeDate } from '@/lib/format';
import { hasErrors, isValidEmail, validateTeam, type FieldErrors } from '@/lib/validation';

const roleLabels = { owner: 'Owner', member: 'Member' } as const;

export function TeamDetailPage() {
  const { teamId } = useParams<{ teamId: string }>();
  const { user } = useAuth();

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [team, setTeam] = useState<Team | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editErrors, setEditErrors] = useState<FieldErrors>({});
  const [editFormError, setEditFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!teamId) return;
    setStatus('loading');
    setError(null);
    const result = await teamService.get(teamId);
    if (!result.ok) {
      setError(result.error.message);
      setStatus('error');
      return;
    }
    setTeam(result.data);
    setStatus('ready');
  }, [teamId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function copyLink(token: string) {
    const url = `${window.location.origin}/team-invite/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedToken(token);
      window.setTimeout(() => setCopiedToken((current) => (current === token ? null : current)), 2000);
    } catch {
      setActionError('Could not copy the link. Select the link text and copy it yourself.');
    }
  }

  if (status === 'loading') {
    return (
      <div>
        <Skeleton height={28} width={220} />
        <div style={{ height: 12 }} />
        <Skeleton height={16} width={420} />
        <div style={{ height: 24 }} />
        <Skeleton height={300} radius={14} />
      </div>
    );
  }

  if (status === 'error') {
    return (
      <ErrorState
        title="The team could not be loaded"
        message={error ?? 'Try again in a moment.'}
        onRetry={() => void load()}
      />
    );
  }

  if (!team) {
    return (
      <EmptyState
        icon={<UsersRound size={20} />}
        title="Team not found"
        description="This team does not exist, or you are not a member. Ask the team owner for an invitation."
        action={
          <Link to="/app/teams" className={buttonClassName('primary', 'md')}>
            Back to teams
          </Link>
        }
      />
    );
  }

  const isOwner = team.role === 'owner';
  const now = Date.now();
  const openInvitations = team.invitations.filter(
    (inv) =>
      !inv.acceptedAt &&
      !inv.declinedAt &&
      !inv.revokedAt &&
      new Date(inv.expiresAt).getTime() > now,
  );

  function openEdit() {
    if (!team) return;
    setEditName(team.name);
    setEditDescription(team.description);
    setEditErrors({});
    setEditFormError(null);
    setEditOpen(true);
  }

  async function handleEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!team) return;
    setEditFormError(null);
    const nextErrors = validateTeam({ name: editName, description: editDescription });
    setEditErrors(nextErrors);
    if (hasErrors(nextErrors)) return;

    setSaving(true);
    const result = await teamService.update(team.id, { name: editName, description: editDescription });
    setSaving(false);
    if (!result.ok) {
      setEditFormError(result.error.message);
      return;
    }
    setTeam(result.data);
    setEditOpen(false);
  }

  function openInvite() {
    setInviteEmail('');
    setInviteError(null);
    setNewToken(null);
    setInviteOpen(true);
  }

  async function handleInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!team) return;
    setInviteError(null);
    const email = inviteEmail.trim();
    if (email && !isValidEmail(email)) {
      setInviteError('Enter a valid email address, or leave it empty for a link anyone can use.');
      return;
    }
    setCreatingInvite(true);
    const result = await teamService.createInvitation(team.id, email || undefined);
    setCreatingInvite(false);
    if (!result.ok) {
      setInviteError(result.error.message);
      return;
    }
    setNewToken(result.data.token);
    await load();
  }

  async function handleRevoke(invitationId: string) {
    setActionError(null);
    setBusyId(invitationId);
    const result = await teamService.revokeInvitation(invitationId);
    setBusyId(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    await load();
  }

  async function handleRemove(userId: string) {
    if (!team) return;
    setActionError(null);
    setBusyId(userId);
    const result = await teamService.removeMember(team.id, userId);
    setBusyId(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    await load();
  }

  return (
    <div className="ws">
      <Link to="/app/teams" className="ws__back">
        <ArrowLeft size={15} aria-hidden="true" />
        Teams
      </Link>

      <PageHeader
        title={team.name}
        description={team.description || 'No description yet.'}
        actions={
          isOwner ? (
            <Button variant="secondary" iconLeft={<PencilLine size={15} aria-hidden="true" />} onClick={openEdit}>
              Edit team
            </Button>
          ) : undefined
        }
        meta={
          <>
            <Badge tone="neutral">Your role: {roleLabels[team.role]}</Badge>
            <Badge tone="outline">
              {team.members.length} {team.members.length === 1 ? 'member' : 'members'}
            </Badge>
            <Badge tone="outline">
              {team.projects.length} {team.projects.length === 1 ? 'project' : 'projects'}
            </Badge>
          </>
        }
      />

      {actionError && (
        <Alert tone="danger" title="The change did not go through" className="team__notice">
          {actionError}
        </Alert>
      )}

      <div className="team__layout">
        <section className="team__section" aria-labelledby="team-projects">
          <div className="team__section-head">
            <h2 id="team-projects" className="dash__h2">
              Projects in this team
            </h2>
            {isOwner && (
              <Link to="/app/projects" className="dash__more">
                Add or move a project
              </Link>
            )}
          </div>
          {team.projects.length === 0 ? (
            <EmptyState
              compact
              icon={<FolderOpen size={18} />}
              title="No projects you can open yet"
              description="A project in a team stays private. Its owner chooses the team from the project page, and can invite you to the project. You can also move your own project here from its page."
            />
          ) : (
            <div className="prj-grid">
              {team.projects.map((project) => (
                <article key={project.id} className="prj-card">
                  <div className="prj-card__head">
                    <div className="prj-card__title-wrap">
                      <h3 className="prj-card__title">
                        <Link to={`/app/projects/${project.id}`} className="prj-card__link">
                          {project.name}
                        </Link>
                      </h3>
                      <Badge tone="outline">{project.role === 'owner' ? 'Project owner' : project.role === 'admin' ? 'Project admin' : project.role === 'member' ? 'Project member' : 'Viewer'}</Badge>
                    </div>
                  </div>
                  <p className="prj-card__desc">{project.description || 'No description yet.'}</p>
                  <div className="prj-card__foot">
                    <span className="prj-card__meta">Team project</span>
                    <Link to={`/app/projects/${project.id}`} className="prj-card__open">
                      Open project
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          )}
          <p className="ws__side-note">
            Team membership alone does not open projects. Each project keeps its own members and roles.
          </p>
        </section>

        <section className="team__section" aria-labelledby="team-members">
          <div className="team__section-head">
            <h2 id="team-members" className="dash__h2">
              Members
            </h2>
            {isOwner && (
              <Button size="sm" iconLeft={<Plus size={15} aria-hidden="true" />} onClick={openInvite}>
                Invite people
              </Button>
            )}
          </div>
          <ul className="ws__members">
            {team.members.map((member) => (
              <li key={member.userId}>
                <Avatar name={member.name} size="sm" />
                <span className="ws__member-name">
                  {member.name}
                  {member.userId === user?.id ? ' (you)' : ''}
                </span>
                <Badge tone={member.role === 'owner' ? 'accent' : 'outline'}>{roleLabels[member.role]}</Badge>
                {isOwner && member.role !== 'owner' && (
                  <button
                    type="button"
                    className="ui-icon-btn ui-icon-btn--sm ui-icon-btn--danger"
                    aria-label={`Remove ${member.name} from the team`}
                    title="Remove from team"
                    disabled={busyId === member.userId}
                    onClick={() => void handleRemove(member.userId)}
                  >
                    <UserMinus size={15} />
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="ws__side-note">
            Owner: {team.ownerName}. Created {formatDate(team.createdAt)}.
            {isOwner
              ? ' Removing someone from the team does not remove them from projects they already belong to.'
              : ' Only the team owner can invite or remove members.'}
          </p>
        </section>

        {isOwner && (
          <section className="team__section" aria-labelledby="team-invites">
            <div className="team__section-head">
              <h2 id="team-invites" className="dash__h2">
                Open invitations
              </h2>
              <Button size="sm" variant="secondary" iconLeft={<Plus size={15} aria-hidden="true" />} onClick={openInvite}>
                New invitation
              </Button>
            </div>
            {openInvitations.length === 0 ? (
              <p className="ws__tree-empty">No open invitations. Create one to invite someone to this team.</p>
            ) : (
              <ul className="team__invites">
                {openInvitations.map((inv) => (
                  <li key={inv.id} className="team__invite">
                    <div className="team__invite-text">
                      <strong>{inv.email ? inv.email : 'Anyone with the link'}</strong>
                      <span>
                        Created {formatRelativeDate(inv.createdAt)} · Expires {formatDate(inv.expiresAt)}
                      </span>
                      <code className="team__invite-link">
                        {`${window.location.origin}/team-invite/${inv.token}`}
                      </code>
                    </div>
                    <div className="team__invite-actions">
                      <button
                        type="button"
                        className="ui-btn ui-btn--secondary ui-btn--sm"
                        onClick={() => void copyLink(inv.token)}
                      >
                        {copiedToken === inv.token ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                        <span className="ui-btn__label">{copiedToken === inv.token ? 'Copied' : 'Copy link'}</span>
                      </button>
                      <button
                        type="button"
                        className="ui-btn ui-btn--ghost ui-btn--sm"
                        disabled={busyId === inv.id}
                        onClick={() => void handleRevoke(inv.id)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span className="ui-btn__label">Revoke</span>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>

      <Modal
        open={editOpen}
        onClose={() => (saving ? undefined : setEditOpen(false))}
        title="Edit team details"
        description="Only the team owner can change these details."
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" form="edit-team-form" loading={saving}>
              Save changes
            </Button>
          </>
        }
      >
        <form id="edit-team-form" className="prj-form" onSubmit={handleEdit} noValidate>
          {editFormError && (
            <Alert tone="danger" title="Could not save the team">
              {editFormError}
            </Alert>
          )}
          <Input
            label="Team name"
            value={editName}
            autoFocus
            maxLength={60}
            onChange={(event) => {
              setEditName(event.target.value);
              if (editErrors.name) setEditErrors((prev) => ({ ...prev, name: '' }));
            }}
            error={editErrors.name || undefined}
          />
          <Textarea
            label="Description"
            optional
            rows={3}
            value={editDescription}
            maxLength={240}
            onChange={(event) => {
              setEditDescription(event.target.value);
              if (editErrors.description) setEditErrors((prev) => ({ ...prev, description: '' }));
            }}
            error={editErrors.description || undefined}
            hint={`${editDescription.trim().length}/240 characters.`}
          />
        </form>
      </Modal>

      <Modal
        open={inviteOpen}
        onClose={() => (creatingInvite ? undefined : setInviteOpen(false))}
        title="Invite people to this team"
        description="Create an invitation link. You can limit it to one email address, or leave the email empty for a link anyone can use."
        footer={
          newToken ? (
            <Button onClick={() => setInviteOpen(false)}>Close</Button>
          ) : (
            <>
              <Button variant="secondary" onClick={() => setInviteOpen(false)} disabled={creatingInvite}>
                Cancel
              </Button>
              <Button type="submit" form="team-invite-form" loading={creatingInvite}>
                Create invitation
              </Button>
            </>
          )
        }
      >
        {newToken ? (
          <div className="prj-form">
            <Alert tone="success" title="Invitation link created">
              Share this link. It expires in 7 days. The invited person must sign in to accept or decline it.
            </Alert>
            <code className="team__invite-link">{`${window.location.origin}/team-invite/${newToken}`}</code>
            <Button
              variant="secondary"
              iconLeft={copiedToken === newToken ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
              onClick={() => void copyLink(newToken)}
            >
              {copiedToken === newToken ? 'Copied' : 'Copy link'}
            </Button>
          </div>
        ) : (
          <form id="team-invite-form" className="prj-form" onSubmit={handleInvite} noValidate>
            {inviteError && (
              <Alert tone="danger" title="Could not create the invitation">
                {inviteError}
              </Alert>
            )}
            <Input
              label="Email"
              optional
              type="email"
              placeholder="Only this email can accept"
              value={inviteEmail}
              autoFocus
              onChange={(event) => {
                setInviteEmail(event.target.value);
                if (inviteError) setInviteError(null);
              }}
            />
            <p className="ws__side-note">
              Leave this empty to create a link that any signed-in person with the link can accept.
            </p>
          </form>
        )}
      </Modal>
    </div>
  );
}
