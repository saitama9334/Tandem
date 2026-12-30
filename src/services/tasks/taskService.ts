import type { AsyncResult, ProjectTask, TaskPriority, TaskStatus } from '@/types/models';
import { isUuid, mapDataError, notConfigured, serviceFail, serviceOk, supabase } from '@/lib/supabase';

export interface TaskInput {
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeId: string | null;
}

interface TaskRow {
  id: string;
  project_id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const TASK_COLUMNS =
  'id, project_id, title, description, status, priority, assignee_id, created_by, created_at, updated_at';

const MISSING_FUNCTIONS =
  'The database is missing the task functions. Run supabase/schema.sql in the Supabase SQL Editor and try again.';

async function currentUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

function mapTaskError(data: { status?: string } | null, fallback: string): AsyncResult<never> | null {
  const status = data?.status;
  if (status === 'unauthenticated') {
    return serviceFail('session_expired', 'Your session has ended. Sign in again.');
  }
  if (status === 'not_allowed') {
    return serviceFail('not_allowed', 'You do not have permission to change tasks in this project.');
  }
  if (status === 'not_found') {
    return serviceFail('not_found', 'This task could not be found.');
  }
  if (status === 'invalid_assignee') {
    return serviceFail('invalid_assignee', 'Pick a person who is a member of this project.');
  }
  if (status === 'already_assigned') {
    return serviceFail('already_assigned', 'This task is already assigned.');
  }
  if (status === 'invalid_input') {
    return serviceFail('invalid_input', 'Check the task title, description, status and priority.');
  }
  if (status !== 'ok') {
    return serviceFail('request_failed', fallback);
  }
  return null;
}

async function loadRows(projectId: string): Promise<AsyncResult<ProjectTask[]>> {
  if (!supabase) return notConfigured();
  const uid = await currentUserId();
  if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');
  if (!isUuid(projectId)) return serviceOk([]);

  const { data, error } = await supabase
    .from('project_tasks')
    .select(TASK_COLUMNS)
    .eq('project_id', projectId)
    .order('created_at', { ascending: true });
  if (error) {
    return { ok: false, error: mapDataError(error, 'Tasks could not be loaded. Try again.') };
  }

  const rows = (data ?? []) as unknown as TaskRow[];

  const ids = new Set<string>();
  for (const row of rows) {
    if (row.assignee_id) ids.add(row.assignee_id);
    if (row.created_by) ids.add(row.created_by);
  }
  const names = new Map<string, string>();
  if (ids.size > 0) {
    const { data: profileRows } = await supabase.from('profiles').select('id, display_name').in('id', [...ids]);
    for (const profile of (profileRows ?? []) as Array<{ id: string; display_name: string }>) {
      names.set(profile.id, profile.display_name);
    }
  }

  return serviceOk(
    rows.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority,
      assigneeId: row.assignee_id ?? undefined,
      assigneeName: row.assignee_id ? names.get(row.assignee_id) ?? 'Member' : undefined,
      createdByName: row.created_by ? names.get(row.created_by) ?? 'Member' : 'Former member',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  );
}

export interface TaskService {
  list(projectId: string): Promise<AsyncResult<ProjectTask[]>>;
  create(projectId: string, input: TaskInput): Promise<AsyncResult<{ id: string }>>;
  update(taskId: string, projectId: string, input: TaskInput): Promise<AsyncResult<null>>;
  setStatus(taskId: string, projectId: string, status: TaskStatus): Promise<AsyncResult<null>>;
  claim(taskId: string, projectId: string): Promise<AsyncResult<null>>;
  release(taskId: string, projectId: string): Promise<AsyncResult<null>>;
  remove(taskId: string, projectId: string): Promise<AsyncResult<null>>;
}

export function createSupabaseTaskService(): TaskService {
  return {
    async list(projectId) {
      return loadRows(projectId);
    },

    async create(projectId, input) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('create_task', {
        p_project_id: projectId,
        p_title: input.title.trim(),
        p_description: input.description.trim(),
        p_status: input.status,
        p_priority: input.priority,
        p_assignee_id: input.assigneeId,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The task could not be created. Try again.') };
      }
      const result = (data ?? {}) as { status?: string; task_id?: string };
      const failed = mapTaskError(result, 'The task could not be created. Try again.');
      if (failed) return failed;
      if (!result.task_id) return serviceFail('request_failed', 'The task could not be created. Try again.');
      return serviceOk({ id: result.task_id });
    },

    async update(taskId, projectId, input) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('update_task', {
        p_task_id: taskId,
        p_title: input.title.trim(),
        p_description: input.description.trim(),
        p_status: input.status,
        p_priority: input.priority,
        p_assignee_id: input.assigneeId,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The task could not be saved. Try again.') };
      }
      const failed = mapTaskError((data ?? {}) as { status?: string }, 'The task could not be saved. Try again.');
      if (failed) return failed;
      return serviceOk(null);
    },

    async setStatus(taskId, projectId, status) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('set_task_status', {
        p_task_id: taskId,
        p_status: status,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The task status could not be changed. Try again.') };
      }
      const failed = mapTaskError((data ?? {}) as { status?: string }, 'The task status could not be changed. Try again.');
      if (failed) return failed;
      return serviceOk(null);
    },

    async claim(taskId, projectId) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('claim_task', { p_task_id: taskId });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The task could not be claimed. Try again.') };
      }
      const failed = mapTaskError((data ?? {}) as { status?: string }, 'The task could not be claimed. Try again.');
      if (failed) return failed;
      return serviceOk(null);
    },

    async release(taskId, projectId) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('release_task', { p_task_id: taskId });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The task could not be released. Try again.') };
      }
      const failed = mapTaskError((data ?? {}) as { status?: string }, 'The task could not be released. Try again.');
      if (failed) return failed;
      return serviceOk(null);
    },

    async remove(taskId, projectId) {
      if (!supabase) return notConfigured();
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('delete_task', { p_task_id: taskId });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
        return { ok: false, error: mapDataError(error, 'The task could not be deleted. Try again.') };
      }
      const failed = mapTaskError((data ?? {}) as { status?: string }, 'The task could not be deleted. Try again.');
      if (failed) return failed;
      return serviceOk(null);
    },
  };
}
