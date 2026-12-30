import type {
  AsyncResult,
  MembershipRole,
  ProjectInvitationInfo,
  ProjectMemberAction,
  ProjectMemberInfo,
  ProjectMemberList,
} from '@/types/models';
import { isUuid, mapDataError, notConfigured, serviceFail, serviceOk, supabase } from '@/lib/supabase';

/**
 * Project member boundary (Phase 8A).
 *
 * Reading the list and open invitations uses the projects query, which Row
 * Level Security already limits to project members. Every change goes through
 * a SECURITY DEFINER database function that takes the acting user from the
 * signed-in session, checks owner/admin on the project, and applies the role
 * rules server side. The client never sends a user id it is not acting for,
 * and it never decides who may be changed.
 */

export interface ProjectMembersService {
  list(projectId: string): Promise<AsyncResult<ProjectMemberList>>;
  invite(
    projectId: string,
    role: MembershipRole,
    email?: string
  ): Promise<AsyncResult<{ id: string; token: string; role: MembershipRole; reused: boolean }>>;
  revokeInvitation(projectId: string, invitationId: string): Promise<AsyncResult<null>>;
  changeRole(projectId: string, userId: string, role: MembershipRole): Promise<AsyncResult<ProjectMemberAction>>;
  removeMember(projectId: string, userId: string): Promise<AsyncResult<ProjectMemberAction>>;
}

export interface InvitationRpcResult {
  status?: string;
  invitation_id?: string;
  token?: string;
  message?: string;
  project_id?: string;
  user_id?: string;
  role?: MembershipRole;
  reused?: boolean;
}

interface MemberRow {
  user_id: string;
  role: MembershipRole;
  added_at: string;
  profiles?: { display_name?: string } | null;
}

interface InvitationRow {
  id: string;
  email: string | null;
  role: MembershipRole;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  token?: string;
}

const MISSING_FUNCTIONS =
  'The database is missing the project member functions. Run supabase/schema.sql in the Supabase SQL Editor and try again.';

function currentUserId(): Promise<string | null> {
  if (!supabase) return Promise.resolve(null);
  return supabase.auth.getSession().then(({ data }) => data.session?.user.id ?? null);
}

function mapMemberRow(row: MemberRow): ProjectMemberInfo {
  return {
    userId: row.user_id,
    name: row.profiles?.display_name ?? 'Member',
    role: row.role,
    addedAt: row.added_at,
  };
}

async function loadMembers(projectId: string): Promise<AsyncResult<ProjectMemberList>> {
  if (!supabase) return notConfigured();
  if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
  const uid = await currentUserId();
  if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

  const { data, error } = await supabase
    .from('projects')
    .select(
      'id, project_members (user_id, role, added_at, profiles (display_name)), project_invitations (id, email, role, created_at, expires_at, accepted_at, revoked_at, token)',
    )
    .eq('id', projectId)
    .limit(1);

  if (error) {
    if (error.code === 'PGRST202') {
      return serviceFail('not_configured', MISSING_FUNCTIONS);
    }
    return { ok: false, error: mapDataError(error, 'Project members could not be loaded. Try again.') };
  }

  const row = (data ?? [])[0] as
    | {
        project_members?: MemberRow[] | null;
        project_invitations?: InvitationRow[] | null;
      }
    | undefined;
  if (!row) {
    // RLS hides projects the signed-in user cannot read.
    return serviceFail('not_found', 'This project could not be found, or you do not have access to it.');
  }

  const members = (row.project_members ?? []).map(mapMemberRow);
  const invitations: ProjectInvitationInfo[] = (row.project_invitations ?? [])
    .filter((invitation) => !invitation.accepted_at && !invitation.revoked_at)
    .map((invitation) => ({
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      createdAt: invitation.created_at,
      expiresAt: invitation.expires_at,
      acceptedAt: invitation.accepted_at,
      revokedAt: invitation.revoked_at,
      token: invitation.token,
    }));

  return serviceOk({ projectId, members, openInvitations: invitations });
}

function mapInvitationResult(
  data: InvitationRpcResult | null
): AsyncResult<{ id: string; token: string; role: MembershipRole; reused: boolean }> {
  if (!data) return serviceFail('request_failed', 'The invitation could not be created. Try again.');
  const status = data.status ?? '';
  if (status === 'unauthenticated') {
    return serviceFail('session_expired', 'Your session has ended. Sign in again.');
  }
  if (status === 'not_allowed') {
    const reason = data.message ?? 'Only the project owner or an admin can invite people.';
    return serviceFail('not_allowed', reason);
  }
  if (status === 'invalid_input') {
    return serviceFail(
      'invalid_input',
      data.message ?? 'Enter a valid email address, or leave it empty for a link anyone can use.',
    );
  }
  if (status !== 'ok') {
    return serviceFail('request_failed', 'The invitation could not be created. Try again.');
  }
  if (!data.invitation_id || !data.token || !data.role) {
    return serviceFail('request_failed', 'The invitation could not be created. Try again.');
  }
  // The stored role is what the database accepted, never the role the
  // browser selected. On reuse it is the role of the existing invitation.
  return serviceOk({
    id: data.invitation_id,
    token: data.token,
    role: data.role,
    reused: data.reused === true,
  });
}

function mapMemberAction(data: Partial<ProjectMemberAction> | null): AsyncResult<ProjectMemberAction> {
  if (!data) return serviceFail('request_failed', 'The change could not be made. Try again.');
  const status = data.status ?? 'request_failed';
  if (status === 'unauthenticated') {
    return { ok: false, error: { code: 'session_expired', message: 'Your session has ended. Sign in again.' } };
  }
  if (status === 'not_allowed') {
    return {
      ok: false,
      error: { code: 'not_allowed', message: data.message ?? 'Only the project owner or an admin can do this.' },
    };
  }
  if (status === 'not_found') {
    return { ok: false, error: { code: 'not_found', message: 'This person is no longer in the project.' } };
  }
  if (status === 'invalid_input') {
    return { ok: false, error: { code: 'invalid_input', message: data.message ?? 'Choose a valid role.' } };
  }
  if (status !== 'ok') {
    return { ok: false, error: { code: 'request_failed', message: 'The change could not be made. Try again.' } };
  }
  return serviceOk({
    projectId: data.projectId ?? '',
    userId: data.userId ?? '',
    role: data.role ?? 'member',
    status: 'ok',
  });
}

export function createSupabaseMembersService(): ProjectMembersService {
  return {
    async list(projectId) {
      return loadMembers(projectId);
    },

    async invite(projectId, role, email) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('create_project_invitation', {
        p_project_id: projectId,
        p_role: role,
        p_email: email?.trim() ? email.trim().toLowerCase() : null,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The invitation could not be created. Try again.') };
      }
      return mapInvitationResult((data ?? {}) as InvitationRpcResult);
    },

    async revokeInvitation(projectId, invitationId) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId) || !isUuid(invitationId)) {
        return serviceFail('not_found', 'Invitation not found.');
      }
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('revoke_project_invitation', {
        p_invitation_id: invitationId,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The invitation could not be revoked. Try again.') };
      }
      const result = (data ?? {}) as { status?: string };
      if (result.status === 'unauthenticated') {
        return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      }
      if (result.status === 'not_allowed') {
        return serviceFail('not_allowed', 'Only the project owner or an admin can revoke invitations.');
      }
      if (result.status === 'not_found') {
        return serviceFail('not_found', 'This invitation could not be found.');
      }
      if (result.status !== 'ok') {
        return serviceFail('request_failed', 'The invitation could not be revoked. Try again.');
      }
      return serviceOk(null);
    },

    async changeRole(projectId, userId, role) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId) || !isUuid(userId)) {
        return serviceFail('not_found', 'Member not found.');
      }
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('update_project_member', {
        p_project_id: projectId,
        p_user_id: userId,
        p_role: role,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The role could not be changed. Try again.') };
      }
      return mapMemberAction(((data ?? {}) as Partial<ProjectMemberAction> & { status?: string }));
    },

    async removeMember(projectId, userId) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId) || !isUuid(userId)) {
        return serviceFail('not_found', 'Member not found.');
      }
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('remove_project_member', {
        p_project_id: projectId,
        p_user_id: userId,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The member could not be removed. Try again.') };
      }
      return mapMemberAction(((data ?? {}) as Partial<ProjectMemberAction> & { status?: string }));
    },
  };
}