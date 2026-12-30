import type { AsyncResult, ProjectActivityEvent, ProjectActivityEventType } from '@/types/models';
import { isUuid, mapDataError, notConfigured, serviceFail, serviceOk, supabase } from '@/lib/supabase';

export interface ActivityPage {
  events: ProjectActivityEvent[];
  hasMore: boolean;
}

export interface ActivityService {
  list(projectId: string, options?: { limit?: number; offset?: number }): Promise<AsyncResult<ActivityPage>>;
}

const PAGE_SIZE = 20;

interface ActivityRow {
  id: string;
  project_id: string;
  actor_id: string | null;
  event_type: ProjectActivityEventType;
  entity_type: string | null;
  entity_id: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

async function currentUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

export function createSupabaseActivityService(): ActivityService {
  return {
    async list(projectId, options = {}) {
      if (!supabase) return notConfigured<ActivityPage>();
      if (!isUuid(projectId)) return serviceOk<ActivityPage>({ events: [], hasMore: false });
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const limit = Math.min(Math.max(options.limit ?? PAGE_SIZE, 1), 50);
      const offset = Math.max(options.offset ?? 0, 0);

      const { data, error } = await supabase
        .from('project_activity')
        .select('id, project_id, actor_id, event_type, entity_type, entity_id, metadata, created_at')
        .eq('project_id', projectId)
        .order('created_at', { ascending: false })
        .range(offset, offset + limit);

      if (error) {
        const mapped = mapDataError(error, 'Activity could not be loaded. Try again.');
        return serviceFail(mapped.code, mapped.message);
      }

      const rows = (data ?? []) as ActivityRow[];
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;

      const ids = new Set<string>();
      for (const row of pageRows) {
        if (row.actor_id) ids.add(row.actor_id);
      }
      const names = new Map<string, string>();
      if (ids.size > 0) {
        const { data: profileRows } = await supabase
          .from('profiles')
          .select('id, display_name')
          .in('id', [...ids]);
        for (const profile of (profileRows ?? []) as Array<{ id: string; display_name: string }>) {
          names.set(profile.id, profile.display_name);
        }
      }

      const events: ProjectActivityEvent[] = pageRows.map((row) => ({
        id: row.id,
        projectId: row.project_id,
        actorId: row.actor_id,
        actorName: row.actor_id ? names.get(row.actor_id) ?? 'Former member' : 'System',
        eventType: row.event_type,
        entityType: row.entity_type,
        entityId: row.entity_id,
        metadata: row.metadata ?? {},
        createdAt: row.created_at,
      }));

      return serviceOk<ActivityPage>({ events, hasMore });
    },
  };
}
