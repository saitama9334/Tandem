import type {
  AsyncResult,
  InvitationStatus,
  MembershipRole,
  Team,
  TeamInvitationCheck,
  TeamInvitationInfo,
  TeamMemberInfo,
  TeamRole,
} from '@/types/models';
import { isUuid, mapDataError, notConfigured, serviceFail, serviceOk, supabase } from '@/lib/supabase';

export interface TeamInput {
  name: string;
  description: string;
}

export interface CreatedInvitation {
  id: string;
  token: string;
}

const TEAM_SELECT = `
  id,
  name,
  description,
  owner_id,
  created_at,
  updated_at,
  team_members (user_id, role, added_at),
  team_invitations (id, email, token, created_at, expires_at, accepted_at, declined_at, revoked_at),
  projects (id, name, description, project_members (user_id, role))
`;

interface TeamMemberRow {
  user_id: string;
  role: TeamRole;
}

interface TeamInvitationRow {
  id: string;
  email: string | null;
  token: string;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  declined_at: string | null;
  revoked_at: string | null;
}

interface TeamProjectRow {
  id: string;
  name: string;
  description: string;
  project_members: Array<{ user_id: string; role: MembershipRole }> | null;
}

interface TeamRow {
  id: string;
  name: string;
  description: string;
  owner_id: string;
  created_at: string;
  updated_at: string;
  team_members: TeamMemberRow[] | null;
  team_invitations: TeamInvitationRow[] | null;
  projects: TeamProjectRow[] | null;
}

interface InvitationRpcResult {
  status?: string;
  team_id?: string;
  team_name?: string;
  email?: string;
}

const STATUSES: InvitationStatus[] = [
  'valid',
  'accepted',
  'already_member',
  'member',
  'expired',
  'revoked',
  'used',
  'declined',
  'email_mismatch',
  'not_found',
  'unauthenticated',
];

function mapInvitationRpc(data: InvitationRpcResult | null): TeamInvitationCheck {
  const raw = data?.status ?? 'not_found';
  const status: InvitationStatus = (STATUSES as string[]).includes(raw) ? (raw as InvitationStatus) : 'not_found';
  return { status, teamId: data?.team_id, teamName: data?.team_name, email: data?.email };
}

async function currentUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

async function loadRows(teamId?: string): Promise<AsyncResult<Team[]>> {
  if (!supabase) return notConfigured();
  const uid = await currentUserId();
  if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

  let query = supabase.from('teams').select(TEAM_SELECT).order('updated_at', { ascending: false });
  if (teamId) {
    if (!isUuid(teamId)) return serviceOk([]);
    query = query.eq('id', teamId).limit(1);
  }

  const { data, error } = await query;
  if (error) {
    return { ok: false, error: mapDataError(error, 'Teams could not be loaded. Try again.') };
  }

  const rows = (data ?? []) as unknown as TeamRow[];

  const ids = new Set<string>();
  for (const row of rows) {
    ids.add(row.owner_id);
    for (const member of row.team_members ?? []) ids.add(member.user_id);
  }
  const names = new Map<string, string>();
  if (ids.size > 0) {
    const { data: profileRows } = await supabase.from('profiles').select('id, display_name').in('id', [...ids]);
    for (const profile of (profileRows ?? []) as Array<{ id: string; display_name: string }>) {
      names.set(profile.id, profile.display_name);
    }
  }

  const teams: Team[] = [];
  for (const row of rows) {
    const members: TeamMemberInfo[] = (row.team_members ?? []).map((member) => ({
      userId: member.user_id,
      name: names.get(member.user_id) ?? 'Member',
      role: member.role,
    }));
    const mine = members.find((member) => member.userId === uid);
    if (!mine) continue; // Defensive: RLS should already hide this row.

    const invitations: TeamInvitationInfo[] = (row.team_invitations ?? [])
      .map((invitation) => ({
        id: invitation.id,
        email: invitation.email,
        token: invitation.token,
        createdAt: invitation.created_at,
        expiresAt: invitation.expires_at,
        acceptedAt: invitation.accepted_at,
        declinedAt: invitation.declined_at,
        revokedAt: invitation.revoked_at,
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const projects: Team['projects'] = [];
    for (const project of row.projects ?? []) {
      const projectMembers = project.project_members ?? [];
      const projectMine = projectMembers.find((member) => member.user_id === uid);
      if (!projectMine) continue; // Team membership alone gives no project access.
      projects.push({
        id: project.id,
        name: project.name,
        description: project.description,
        role: projectMine.role,
      });
    }

    teams.push({
      id: row.id,
      name: row.name,
      description: row.description,
      ownerId: row.owner_id,
      ownerName: names.get(row.owner_id) ?? 'Team owner',
      role: mine.role,
      members,
      invitations,
      projects,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  return serviceOk(teams);
}

export interface TeamService {
  list(): Promise<AsyncResult<Team[]>>;
  get(teamId: string): Promise<AsyncResult<Team | null>>;
  create(input: TeamInput): Promise<AsyncResult<{ id: string }>>;
  update(teamId: string, input: TeamInput): Promise<AsyncResult<Team>>;
  createInvitation(teamId: string, email?: string): Promise<AsyncResult<CreatedInvitation>>;
  revokeInvitation(invitationId: string): Promise<AsyncResult<null>>;
  removeMember(teamId: string, userId: string): Promise<AsyncResult<null>>;
  previewInvitation(token: string): Promise<AsyncResult<TeamInvitationCheck>>;
  acceptInvitation(token: string): Promise<AsyncResult<TeamInvitationCheck>>;
  declineInvitation(token: string): Promise<AsyncResult<TeamInvitationCheck>>;
}

const MISSING_FUNCTIONS =
  'The database is missing the team functions. Run supabase/schema.sql in the Supabase SQL Editor and try again.';

export function createSupabaseTeamService(): TeamService {
  return {
    async list() {
      return loadRows();
    },

    async get(teamId) {
      const result = await loadRows(teamId);
      if (!result.ok) return result;
      return serviceOk(result.data[0] ?? null);
    },

    async create(input) {
      if (!supabase) return notConfigured();
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('create_team', {
        p_name: input.name.trim(),
        p_description: input.description.trim(),
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The team could not be created. Try again.') };
      }
      const result = (data ?? {}) as { status?: string; team_id?: string };
      if (result.status === 'unauthenticated') {
        return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      }
      if (result.status === 'invalid_input') {
        return serviceFail('invalid_input', 'Check the team name and description.');
      }
      if (result.status !== 'ok' || !result.team_id) {
        return serviceFail('request_failed', 'The team could not be created. Try again.');
      }
      return serviceOk({ id: result.team_id });
    },

    async update(teamId, input) {
      if (!supabase) return notConfigured();
      if (!isUuid(teamId)) return serviceFail('not_found', 'Team not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('update_team', {
        p_team_id: teamId,
        p_name: input.name.trim(),
        p_description: input.description.trim(),
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The team could not be saved. Try again.') };
      }
      const result = (data ?? {}) as { status?: string };
      if (result.status === 'unauthenticated') {
        return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      }
      if (result.status === 'not_allowed') {
        return serviceFail('not_allowed', 'Only the team owner can change team details.');
      }
      if (result.status === 'invalid_input') {
        return serviceFail('invalid_input', 'Check the team name and description.');
      }
      if (result.status !== 'ok') {
        return serviceFail('request_failed', 'The team could not be saved. Try again.');
      }

      const updated = await loadRows(teamId);
      if (!updated.ok) return updated;
      const team = updated.data[0];
      if (!team) return serviceFail('not_found', 'This team could not be found.');
      return serviceOk(team);
    },

    async createInvitation(teamId, email) {
      if (!supabase) return notConfigured();
      if (!isUuid(teamId)) return serviceFail('not_found', 'Team not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('create_team_invitation', {
        p_team_id: teamId,
        p_email: email?.trim() ? email.trim().toLowerCase() : null,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The invitation could not be created. Try again.') };
      }
      const result = (data ?? {}) as { status?: string; invitation_id?: string; token?: string };
      if (result.status === 'unauthenticated') {
        return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      }
      if (result.status === 'not_allowed') {
        return serviceFail('not_allowed', 'Only the team owner can invite people.');
      }
      if (result.status === 'invalid_input') {
        return serviceFail('invalid_input', 'Enter a valid email address, or leave it empty for a link anyone can use.');
      }
      if (result.status !== 'ok' || !result.invitation_id || !result.token) {
        return serviceFail('request_failed', 'The invitation could not be created. Try again.');
      }
      return serviceOk({ id: result.invitation_id, token: result.token });
    },

    async revokeInvitation(invitationId) {
      if (!supabase) return notConfigured();
      if (!isUuid(invitationId)) return serviceFail('not_found', 'Invitation not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('revoke_team_invitation', { p_invitation_id: invitationId });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The invitation could not be revoked. Try again.') };
      }
      const result = (data ?? {}) as { status?: string };
      if (result.status === 'unauthenticated') {
        return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      }
      if (result.status === 'not_allowed') {
        return serviceFail('not_allowed', 'Only the team owner can revoke invitations.');
      }
      if (result.status === 'not_found') {
        return serviceFail('not_found', 'This invitation could not be found.');
      }
      if (result.status !== 'ok') {
        return serviceFail('request_failed', 'The invitation could not be revoked. Try again.');
      }
      return serviceOk(null);
    },

    async removeMember(teamId, userId) {
      if (!supabase) return notConfigured();
      if (!isUuid(teamId) || !isUuid(userId)) return serviceFail('not_found', 'Member not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('remove_team_member', {
        p_team_id: teamId,
        p_user_id: userId,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The member could not be removed. Try again.') };
      }
      const result = (data ?? {}) as { status?: string };
      if (result.status === 'unauthenticated') {
        return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      }
      if (result.status === 'not_allowed') {
        return serviceFail('not_allowed', 'Only the team owner can remove members.');
      }
      if (result.status === 'invalid_input') {
        return serviceFail('invalid_input', 'The team owner cannot be removed.');
      }
      if (result.status !== 'ok') {
        return serviceFail('request_failed', 'The member could not be removed. Try again.');
      }
      return serviceOk(null);
    },

    async previewInvitation(token) {
      if (!supabase) return notConfigured();
      if (!isUuid(token)) return serviceOk({ status: 'not_found' });
      const { data, error } = await supabase.rpc('get_team_invitation', { p_token: token });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The invitation could not be checked. Try again.') };
      }
      return serviceOk(mapInvitationRpc(data as InvitationRpcResult | null));
    },

    async acceptInvitation(token) {
      if (!supabase) return notConfigured();
      if (!isUuid(token)) return serviceOk({ status: 'not_found' });
      const { data, error } = await supabase.rpc('accept_team_invitation', { p_token: token });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The invitation could not be accepted. Try again.') };
      }
      return serviceOk(mapInvitationRpc(data as InvitationRpcResult | null));
    },

    async declineInvitation(token) {
      if (!supabase) return notConfigured();
      if (!isUuid(token)) return serviceOk({ status: 'not_found' });
      const { data, error } = await supabase.rpc('decline_team_invitation', { p_token: token });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The invitation could not be declined. Try again.') };
      }
      return serviceOk(mapInvitationRpc(data as InvitationRpcResult | null));
    },
  };
}
