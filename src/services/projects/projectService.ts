import type { AsyncResult, MembershipRole, Project, ProjectFile, ProjectFolder, ProjectMemberInfo } from '@/types/models';
import { isUuid, mapDataError, notConfigured, serviceFail, serviceOk, supabase } from '@/lib/supabase';

export interface CreateProjectInput {
  name: string;
  description: string;
}

/**
 * Project boundary.
 *
 * Access is enforced by PostgreSQL Row Level Security, not by these methods:
 * the database decides which projects, members and files the signed-in user
 * can read, create or delete. The queries below never send a user id to
 * "act as" someone else.
 */
export interface ProjectService {
  list(): Promise<AsyncResult<Project[]>>;
  get(projectId: string): Promise<AsyncResult<Project | null>>;
  create(input: CreateProjectInput): Promise<AsyncResult<Project>>;
  update(projectId: string, input: CreateProjectInput): Promise<AsyncResult<Project>>;
  /** Put the project in a team, or make it personal again with null. Owner only. */
  setTeam(projectId: string, teamId: string | null): Promise<AsyncResult<Project>>;
  remove(projectId: string): Promise<AsyncResult<null>>;
}

const PROJECT_SELECT = `
  id,
  name,
  description,
  owner_id,
  team_id,
  teams (id, name),
  created_at,
  updated_at,
  project_members (user_id, role),
  project_files (id, path, language, content, revision, updated_at),
  project_folders (id, path, created_at)
`;

interface MemberRow {
  user_id: string;
  role: MembershipRole;
}

interface FileRow {
  id: string;
  path: string;
  language: string;
  content: string;
  revision: number;
  updated_at: string;
}

interface FolderRow {
  id: string;
  path: string;
  created_at: string;
}

interface ProjectRow {
  id: string;
  name: string;
  description: string;
  owner_id: string;
  team_id: string | null;
  teams: { id: string; name: string } | null;
  created_at: string;
  updated_at: string;
  project_members: MemberRow[] | null;
  project_files: FileRow[] | null;
  project_folders: FolderRow[] | null;
}

async function currentUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

async function loadRows(projectId?: string): Promise<AsyncResult<Project[]>> {
  if (!supabase) return notConfigured();
  const uid = await currentUserId();
  if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

  let query = supabase.from('projects').select(PROJECT_SELECT).order('updated_at', { ascending: false });
  if (projectId) {
    if (!isUuid(projectId)) return serviceOk([]);
    query = query.eq('id', projectId).limit(1);
  }

  const { data, error } = await query;
  if (error) {
    return { ok: false, error: mapDataError(error, 'Projects could not be loaded. Try again.') };
  }

  const rows = (data ?? []) as unknown as ProjectRow[];

  // Resolve display names for owners and members. Row Level Security lets a
  // user read profiles only for themselves and people who share a project.
  const ids = new Set<string>();
  for (const row of rows) {
    ids.add(row.owner_id);
    for (const member of row.project_members ?? []) ids.add(member.user_id);
  }
  const names = new Map<string, string>();
  if (ids.size > 0) {
    const { data: profileRows } = await supabase.from('profiles').select('id, display_name').in('id', [...ids]);
    for (const profile of (profileRows ?? []) as Array<{ id: string; display_name: string }>) {
      names.set(profile.id, profile.display_name);
    }
  }

  const projects: Project[] = [];
  for (const row of rows) {
    const members: ProjectMemberInfo[] = (row.project_members ?? []).map((member) => ({
      userId: member.user_id,
      name: names.get(member.user_id) ?? 'Member',
      role: member.role,
    }));
    const mine = members.find((member) => member.userId === uid);
    if (!mine) continue; // Defensive: RLS should already hide this row.

    const files: ProjectFile[] = (row.project_files ?? [])
      .map((file) => ({
        id: file.id,
        path: file.path,
        language: file.language,
        content: file.content,
        revision: file.revision ?? 1,
        updatedAt: file.updated_at,
      }))
      .sort((a, b) => a.path.localeCompare(b.path));

    const folders: ProjectFolder[] = (row.project_folders ?? [])
      .map((folder) => ({ id: folder.id, path: folder.path, createdAt: folder.created_at }))
      .sort((a, b) => a.path.localeCompare(b.path));

    projects.push({
      id: row.id,
      name: row.name,
      description: row.description,
      ownerId: row.owner_id,
      ownerName: names.get(row.owner_id) ?? 'Project owner',
      teamId: row.team_id ?? row.teams?.id ?? undefined,
      teamName: row.teams?.name ?? undefined,
      role: mine.role,
      members,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      files,
      folders,
    });
  }

  return serviceOk(projects);
}

export function createSupabaseProjectService(): ProjectService {
  return {
    async list() {
      return loadRows();
    },

    async get(projectId) {
      const result = await loadRows(projectId);
      if (!result.ok) return result;
      return serviceOk(result.data[0] ?? null);
    },

    async create(input) {
      if (!supabase) return notConfigured();
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      // Create through a database function. It sets the owner from the
      // signed-in session and adds the owner membership and starter README.
      const { data, error } = await supabase.rpc('create_project', {
        p_name: input.name.trim(),
        p_description: input.description.trim(),
      });

      if (error) {
        if (error.code === '23514') {
          return serviceFail('invalid_input', 'Check the project name and description.');
        }
        if (error.code === 'PGRST202') {
          return serviceFail(
            'not_configured',
            'The database is missing the create_project function. Run supabase/schema.sql in the Supabase SQL Editor and try again.'
          );
        }
        return { ok: false, error: mapDataError(error, 'The project could not be created. Try again.') };
      }

      const result = (data ?? {}) as { status?: string; project_id?: string };
      if (result.status === 'unauthenticated') {
        return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      }
      if (result.status === 'invalid_input') {
        return serviceFail('invalid_input', 'Check the project name and description.');
      }
      if (result.status !== 'ok' || !result.project_id) {
        return serviceFail('request_failed', 'The project could not be created. Try again.');
      }

      const created = await loadRows(result.project_id);
      if (!created.ok) return created;
      const project = created.data[0];
      if (!project) return serviceFail('not_found', 'The project was created but could not be loaded.');
      return serviceOk(project);
    },

    async update(projectId, input) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('update_project', {
        p_project_id: projectId,
        p_name: input.name.trim(),
        p_description: input.description.trim(),
      });

      if (error) {
        if (error.code === 'PGRST202') {
          return serviceFail(
            'not_configured',
            'The database is missing the update_project function. Run supabase/schema.sql in the Supabase SQL Editor and try again.'
          );
        }
        return { ok: false, error: mapDataError(error, 'The project could not be saved. Try again.') };
      }

      const result = (data ?? {}) as { status?: string; project_id?: string };
      if (result.status === 'unauthenticated') {
        return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      }
      if (result.status === 'not_allowed') {
        return serviceFail('not_allowed', 'Only the project owner can change these details.');
      }
      if (result.status === 'invalid_input') {
        return serviceFail('invalid_input', 'Check the project name and description.');
      }
      if (result.status !== 'ok') {
        return serviceFail('request_failed', 'The project could not be saved. Try again.');
      }

      const updated = await loadRows(projectId);
      if (!updated.ok) return updated;
      const project = updated.data[0];
      if (!project) return serviceFail('not_found', 'This project could not be found.');
      return serviceOk(project);
    },

    async setTeam(projectId, teamId) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('set_project_team', {
        p_project_id: projectId,
        p_team_id: teamId,
      });
      if (error) {
        if (error.code === 'PGRST202') {
          return serviceFail(
            'not_configured',
            'The database is missing the team functions. Run supabase/schema.sql in the Supabase SQL Editor and try again.'
          );
        }
        return { ok: false, error: mapDataError(error, 'The project team could not be changed. Try again.') };
      }

      const result = (data ?? {}) as { status?: string };
      if (result.status === 'unauthenticated') {
        return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      }
      if (result.status === 'not_allowed') {
        return serviceFail('not_allowed', 'Only the project owner can change the team. You must also be a member of the team.');
      }
      if (result.status === 'not_found') {
        return serviceFail('not_found', 'This project could not be found.');
      }
      if (result.status !== 'ok') {
        return serviceFail('request_failed', 'The project team could not be changed. Try again.');
      }

      const updated = await loadRows(projectId);
      if (!updated.ok) return updated;
      const project = updated.data[0];
      if (!project) return serviceFail('not_found', 'This project could not be found.');
      return serviceOk(project);
    },

    async remove(projectId) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.from('projects').delete().eq('id', projectId).select('id');
      if (error) {
        return { ok: false, error: mapDataError(error, 'The project could not be deleted. Try again.') };
      }
      if (!data || data.length === 0) {
        return serviceFail('not_allowed', 'Only the project owner can delete this project.');
      }
      return serviceOk(null);
    },
  };
}
