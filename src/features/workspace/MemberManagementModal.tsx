import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, Crown, Link2, Plus, ShieldCheck, Trash2, UsersRound } from 'lucide-react';
import type { MembershipRole, ProjectMemberList } from '@/types/models';
import { membersService } from '@/services';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Input,
  Modal,
  Select,
  type BadgeTone,
} from '@/components/ui';
import { formatDate } from '@/lib/format';

const ROLE_LABELS: Record<MembershipRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  viewer: 'Viewer',
};

const ROLE_TONES: Record<MembershipRole, BadgeTone> = {
  owner: 'accent',
  admin: 'info',
  member: 'outline',
  viewer: 'neutral',
};

interface MemberManagementModalProps {
  open: boolean;
  projectId: string;
  projectName: string;
  myRole: MembershipRole;
  onClose: () => void;
  onChanged: () => void;
}

type InviteRole = Exclude<MembershipRole, 'owner'>;

const INVITE_ROLES: Array<{ value: InviteRole; label: string; note: string }> = [
  { value: 'member', label: 'Member', note: 'Can edit files and tasks.' },
  { value: 'admin', label: 'Admin', note: 'Can manage the project and its members.' },
  { value: 'viewer', label: 'Viewer', note: 'Can read files and tasks only.' },
];

export function MemberManagementModal({
  open,
  projectId,
  projectName,
  myRole,
  onClose,
  onChanged,
}: MemberManagementModalProps) {
  const [data, setData] = useState<ProjectMemberList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<InviteRole>('member');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [newInvite, setNewInvite] = useState<{
    token: string;
    role: MembershipRole;
    email: string | null;
    reused: boolean;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const canManage = myRole === 'owner' || myRole === 'admin';

  const load = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    setError(null);
    const result = await membersService.list(projectId);
    setLoading(false);
    if (result.ok) {
      setData(result.data);
    } else {
      setData(null);
      setError(result.error.message);
    }
  }, [open, projectId]);

  useEffect(() => {
    if (open) void load();
  }, [load, open]);

  useEffect(() => {
    setCopied(false);
  }, [newInvite]);

  async function handleInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setInviteError(null);
    setActionError(null);
    const email = inviteEmail.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      setInviteError('Enter a valid email address, or leave it empty for a link anyone can use.');
      return;
    }
    setInviteBusy(true);
    const result = await membersService.invite(projectId, inviteRole, email || undefined);
    setInviteBusy(false);
    if (!result.ok) {
      setInviteError(result.error.message);
      return;
    }
    setInviteEmail('');
    // Show the role the database stored, not the role that was selected in
    // the form. Reusing an invitation keeps its original role.
    setNewInvite({
      token: result.data.token,
      role: result.data.role,
      email: email || null,
      reused: result.data.reused,
    });
    await load();
  }

  async function handleRevoke(invitationId: string) {
    setActionError(null);
    setBusy(invitationId);
    const result = await membersService.revokeInvitation(projectId, invitationId);
    setBusy(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    onChanged();
    await load();
  }

  async function handleRole(userId: string, role: MembershipRole) {
    setActionError(null);
    setBusy(userId);
    const result = await membersService.changeRole(projectId, userId, role);
    setBusy(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    await load();
  }

  async function handleRemove(userId: string) {
    setActionError(null);
    setBusy(userId);
    const result = await membersService.removeMember(projectId, userId);
    setBusy(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    await load();
  }

  async function copyLink(token: string) {
    const url = `${window.location.origin}/invite/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setActionError('Could not copy the link. Select the link text and copy it yourself.');
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Project members"
      description={`Who can access ${projectName}. Only the owner or an admin can change this list.`}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      {loading && !data ? (
        <div className="mm__body">
          <div className="mm__skeleton" aria-hidden="true" />
          <div className="mm__skeleton mm__skeleton--short" aria-hidden="true" />
          <div className="mm__skeleton" aria-hidden="true" />
        </div>
      ) : (
        <div className="mm__body">
          {error && (
            <Alert tone="danger" title="The member list could not be loaded">
              {error}
            </Alert>
          )}

          {!canManage && (
            <Alert tone="info" title="You have read-only access to this list">
              The owner or an admin can invite people, change roles and remove members. You can still open
              this project to read its files and tasks.
            </Alert>
          )}

          {actionError && (
            <Alert tone="danger" title="That change did not go through">
              {actionError}
            </Alert>
          )}

          <div className="mm__section">
            <div className="mm__section-head">
              <h3 className="mm__h3">
                <UsersRound size={15} aria-hidden="true" />
                Members ({data?.members.length ?? 0})
              </h3>
              {canManage && (
                <Button size="sm" iconLeft={<Plus size={14} aria-hidden="true" />} onClick={() => setInviteOpen(true)}>
                  Invite
                </Button>
              )}
            </div>

            {data && data.members.length === 0 && (
              <p className="mm__empty">No members yet.</p>
            )}

            <ul className="mm__members">
              {data?.members.map((member) => (
                <li key={member.userId} className="mm__member">
                  <Avatar name={member.name} size="sm" />
                  <span className="mm__member-name">
                    {member.name}
                  </span>
                  <Badge tone={ROLE_TONES[member.role]}>{ROLE_LABELS[member.role]}</Badge>
                  {member.role === 'owner' && (
                    <Badge tone="neutral">
                      <Crown size={11} aria-hidden="true" />
                      Owner
                    </Badge>
                  )}
                  {canManage && member.role !== 'owner' && (
                    <span className="mm__member-actions">
                      <Select
                        label={`Role for ${member.name}`}
                        value={member.role}
                        disabled={busy === member.userId}
                        className="mm__role-select"
                        onChange={(event) => void handleRole(member.userId, event.target.value as MembershipRole)}
                      >
                        <option value="member">Member</option>
                        <option value="admin">Admin</option>
                        <option value="viewer">Viewer</option>
                      </Select>
                      <button
                        type="button"
                        className="ui-icon-btn ui-icon-btn--sm ui-icon-btn--danger"
                        aria-label={`Remove ${member.name} from the project`}
                        title="Remove from project"
                        disabled={busy === member.userId}
                        onClick={() => void handleRemove(member.userId)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>

            <p className="mm__note">
              Removing a member stops their access right away. Their files and tasks stay in the project.
            </p>
          </div>

          {canManage && (
            <div className="mm__section">
              <div className="mm__section-head">
                <h3 className="mm__h3">
                  <ShieldCheck size={15} aria-hidden="true" />
                  Open invitations ({data?.openInvitations.length ?? 0})
                </h3>
                <Button size="sm" variant="secondary" iconLeft={<Plus size={14} aria-hidden="true" />} onClick={() => setInviteOpen(true)}>
                  Invite someone
                </Button>
              </div>

              {data && data.openInvitations.length === 0 && (
                <p className="mm__empty">No open invitations. Send an invitation to add the next person.</p>
              )}

              <ul className="mm__invites">
                {data?.openInvitations.map((invitation) => {
                  const url = `${window.location.origin}/invite/${invitation.token}`;
                  const soon = new Date(invitation.expiresAt).getTime() - Date.now() < 1000 * 60 * 60 * 24 * 2;
                  return (
                    <li key={invitation.id} className="mm__invite">
                      <div className="mm__invite-text">
                        <strong>{invitation.email ?? 'Anyone with the link'}</strong>
                        <span>
                          Role: {ROLE_LABELS[invitation.role]} · Expires {formatDate(invitation.expiresAt)}
                          {soon && ' (soon)'}
                        </span>
                        <code className="mm__invite-link">{url}</code>
                      </div>
                      <div className="mm__invite-actions">
                        <Button
                          size="sm"
                          variant="secondary"
                          iconLeft={copied && newInvite?.token === invitation.token ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                          onClick={() => void copyLink(invitation.token ?? '')}
                        >
                          {copied && newInvite?.token === invitation.token ? 'Copied' : 'Copy link'}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          iconLeft={<Trash2 size={13} aria-hidden="true" />}
                          disabled={busy === invitation.id}
                          onClick={() => void handleRevoke(invitation.id)}
                        >
                          Revoke
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>

              <p className="mm__note">
                An invitation works once. After it is accepted it stops working, so the link cannot be reused.
                Link invitations can be accepted by any signed-in person.
              </p>
            </div>
          )}
        </div>
      )}

      <Modal
        open={inviteOpen}
        onClose={() => (inviteBusy ? undefined : setInviteOpen(false))}
        title="Invite to this project"
        description="Choose the role the person will get. The owner role cannot be given away."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setInviteOpen(false)} disabled={inviteBusy}>
              Cancel
            </Button>
            <Button type="submit" form="mm-invite-form" loading={inviteBusy}>
              Create invitation
            </Button>
          </>
        }
      >
        <form id="mm-invite-form" className="prj-form" onSubmit={handleInvite} noValidate>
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
            error={inviteError ?? undefined}
            hint="Leave empty to make a link that any signed-in person can accept."
          />
          <Select
            label="Role"
            value={inviteRole}
            onChange={(event) => setInviteRole(event.target.value as InviteRole)}
            hint={INVITE_ROLES.find((role) => role.value === inviteRole)?.note}
          >
            {INVITE_ROLES.map((role) => (
              <option key={role.value} value={role.value}>
                {role.label}
              </option>
            ))}
          </Select>
        </form>
      </Modal>

      <Modal
        open={newInvite !== null}
        onClose={() => setNewInvite(null)}
        title="Invitation link created"
        description="Send this link to the person. It works once and expires in 7 days."
        size="sm"
        footer={
          <>
            <Button
              variant="secondary"
              iconLeft={<Link2 size={14} aria-hidden="true" />}
              onClick={() => newInvite && void copyLink(newInvite.token)}
            >
              {copied ? 'Copied' : 'Copy link'}
            </Button>
            <Button onClick={() => setNewInvite(null)}>Done</Button>
          </>
        }
      >
        {newInvite && (
          <div className="prj-form">
            <Alert tone="success" title="Share this link">
              {newInvite.email
                ? `This invitation is limited to ${newInvite.email}.`
                : 'Any signed-in person with this link can accept it.'}{' '}
              {newInvite.reused
                ? newInvite.email
                  ? `This link was already open for ${newInvite.email}, so it was reused and keeps its old role.`
                  : 'This link was already open, so it was reused and keeps its old role.'
                : `Role: ${ROLE_LABELS[newInvite.role]}.`}
            </Alert>
            <code className="mm__invite-link">{`${window.location.origin}/invite/${newInvite.token}`}</code>
            <p className="mm__note">
              If you close this window the link is still in the invitation list above. You can copy it again
              from there.
            </p>
          </div>
        )}
      </Modal>
    </Modal>
  );
}
