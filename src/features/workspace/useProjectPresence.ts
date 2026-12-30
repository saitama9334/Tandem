import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectPresenceState, PresenceStatus } from '@/types/models';
import { supabase } from '@/lib/supabase';
import { createSupabasePresenceService } from '@/services/projects/presenceService';

const presenceService = createSupabasePresenceService();

const STALE_PRUNE_MS = 90 * 1000;



interface PresenceRow {
  user_id: string;
  project_id: string;
  status: PresenceStatus;
  last_seen_at: string;
}

/**
 * Track one user's presence in one project and expose the project's live list.
 *
 * Lifecycle:
 *  - On mount: load the current state, then subscribe to this project's rows.
 *  - Report online when the tab is visible, idle when it is hidden.
 *  - On reconnect (window online): reload and report again.
 *  - On unmount or leaving the project: unsubscribe, then clear this user's row.
 *
 * The database is the source of truth. Realtime only pushes changes. A stale
 * row is filtered by live_project_presence (90 seconds), so a crashed tab does
 * not show someone as present forever. Multiple tabs report and clear the same
 * per-user row; the last clear wins, which matches "present if any tab is open"
 * only while a tab is actively reporting. If two tabs share a user, the later
 * clear can remove the row while the other tab is still open; the next
 * visibility or reconnect reports it again, and the 90-second rule hides the
 * gap.
 */

export function useProjectPresence(projectId: string | null | undefined, userId: string | null | undefined) {
  const [users, setUsers] = useState<ProjectPresenceState['users']>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);

  const channelRef = useRef<import('@supabase/supabase-js').RealtimeChannel | null>(null);
  const aliveRef = useRef(true);

  const applyRows = useCallback((rows: PresenceRow[]) => {
    setUsers((prev) => {
      const byId = new Map(prev.map((user) => [user.userId, user]));
      for (const row of rows) {
        if (row.status === 'offline') continue;
        byId.set(row.user_id, {
          userId: row.user_id,
          name: byId.get(row.user_id)?.name ?? 'Member',
          status: row.status,
          lastSeenAt: row.last_seen_at,
        });
      }
      const live = new Set(rows.filter((row) => row.status !== 'offline').map((row) => row.user_id));
      return [...byId.values()].filter((user) => live.has(user.userId));
    });
  }, []);

  const load = useCallback(async () => {
    if (!projectId) return;
    const result = await presenceService.load(projectId);
    if (!aliveRef.current) return;
    if (result.ok) {
      setUsers(result.data.users);
      setStatus('ready');
      setError(null);
    } else if (result.error.code !== 'not_configured') {
      setError(result.error.message);
      setStatus('error');
    }
  }, [projectId]);

  useEffect(() => {
    aliveRef.current = true;
    if (!projectId || !userId) {
      setStatus('idle');
      return;
    }

    setStatus('loading');
    setUsers([]);
    setError(null);

    let disposed = false;
    void (async () => {
      await load();
      if (disposed || !supabase) return;

      const channel = supabase
        .channel(`project-presence:${projectId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'project_presence', filter: `project_id=eq.${projectId}` },
          (payload) => {
            const row = payload.new as PresenceRow;
            if (row && row.project_id === projectId) applyRows([row]);
          }
        )
        .subscribe();

      if (!disposed) channelRef.current = channel;
    })();

    const report = () => {
      if (!disposed) {
        void presenceService.setStatus(projectId, document.hidden ? 'idle' : 'online');
      }
    };

    const handleVisibility = () => {
      if (!disposed) report();
    };

    const handleOnline = () => {
      if (disposed) return;
      void load();
      report();
    };

    const handlePageHide = () => {
      // Best-effort clear. If the tab dies before this runs, the 90-second
      // stale rule in live_project_presence hides the row.
      void presenceService.clear(projectId);
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      disposed = true;
      aliveRef.current = false;
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('pagehide', handlePageHide);

      const channel = channelRef.current;
      channelRef.current = null;
      if (channel) void channel.unsubscribe();
      void presenceService.clear(projectId);
    };
  }, [projectId, userId, load, applyRows]);

  const setLocalStatus = useCallback(
    (next: Exclude<PresenceStatus, 'offline'>) => {
      if (!projectId) return;
      void presenceService.setStatus(projectId, next);
    },
    [projectId]
  );

  return { users, status, error, setLocalStatus, stalePruneMs: STALE_PRUNE_MS };
}