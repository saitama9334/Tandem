import type { AsyncResult, ProjectPresenceState, PresenceStatus } from '@/types/models';
import { mapDataError, notConfigured, serviceFail, serviceOk, supabase } from '@/lib/supabase';

/**
 * Project presence boundary (Phase 8B.1).
 *
 * Presence is scoped to one project and one signed-in user. The server is the
 * source of truth: the client may only call the SECURITY DEFINER functions
 * that check its own session and project membership. The client never sends a
 * user id and never decides who is present.
 *
 * The client reads state with an RPC and writes its own state with another RPC.
 * Realtime (wired in the workspace hook) pushes row changes so the list updates
 * live. If Realtime is unavailable the last known state stays on screen and no
 * polling loop starts.
 */

export interface ProjectPresenceService {
  /** Read the current live presence for a project. */
  load(projectId: string): Promise<AsyncResult<ProjectPresenceState>>;
  /** Report this user's state for a project. */
  setStatus(projectId: string, status: Exclude<PresenceStatus, 'offline'>): Promise<AsyncResult<null>>;
  /** Clear this user's row when leaving the workspace. */
  clear(projectId: string): Promise<AsyncResult<null>>;
}

interface PresenceRow {
  user_id: string;
  status: PresenceStatus;
  last_seen_at: string;
}

interface PresenceProfile {
  id: string;
  display_name?: string | null;
}


async function callRpc<T>(
  fn: string,
  args: Record<string, unknown>
): Promise<AsyncResult<T>> {
  if (!supabase) return notConfigured<T>();
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    const mapped = mapDataError(error, 'Could not update presence.');
    return serviceFail(mapped.code, mapped.message);
  }
  return serviceOk(data as T);
}

export function createSupabasePresenceService(): ProjectPresenceService {
  return {
    async load(projectId) {
      if (!supabase) return notConfigured<ProjectPresenceState>();
      const { data, error } = await supabase.rpc('live_project_presence', { p_project_id: projectId });
      if (error) {
        const mapped = mapDataError(error, 'Could not load presence.');
        return serviceFail(mapped.code, mapped.message);
      }

      const rows = (data ?? []) as PresenceRow[];
      const ids = rows.map((row) => row.user_id);
      const names: Record<string, string> = {};

      if (ids.length > 0) {
        // The profiles select is limited by RLS to people who share a project
        // with the caller, so no names outside the project leak.
        const { data: profiles, error: profileError } = await supabase
          .from('profiles')
          .select('id, display_name')
          .in('id', ids);
        if (!profileError) {
          for (const profile of (profiles ?? []) as PresenceProfile[]) {
            names[profile.id] = profile.display_name?.trim() || 'Member';
          }
        }
      }

      return serviceOk<ProjectPresenceState>({
        projectId,
        users: rows.map((row) => ({
          userId: row.user_id,
          name: names[row.user_id] ?? 'Member',
          status: row.status,
          lastSeenAt: row.last_seen_at,
        })),
      });
    },

    async setStatus(projectId, status) {
      const result = await callRpc<{ status?: string }>('set_project_presence', {
        p_project_id: projectId,
        p_status: status,
      });
      if (!result.ok) return result;
      if (result.data.status !== 'ok') {
        return serviceFail('not_allowed', result.data.status ?? 'You cannot report presence here.');
      }
      return serviceOk<null>(null);
    },

    async clear(projectId) {
      const result = await callRpc<{ status?: string }>('clear_project_presence', {
        p_project_id: projectId,
      });
      if (!result.ok) return result;
      return serviceOk<null>(null);
    },
  };
}