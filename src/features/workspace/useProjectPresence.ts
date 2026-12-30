import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectPresenceState, PresenceStatus } from '@/types/models';
import { supabase } from '@/lib/supabase';
import { createSupabasePresenceService } from '@/services/projects/presenceService';

const presenceService = createSupabasePresenceService();

const STALE_PRUNE_MS = 90 * 1000;

/**
 * Track one user's presence in one project and expose the project's live list.
 *
 * Source of truth: the `project_presence` table, written only through SECURITY
 * DEFINER functions that check the signed-in user and project membership. The
 * authoritative list (with names and the 90 second stale filter) comes from
 * `live_project_presence` via `presenceService.load`.
 *
 * Live updates: a Supabase Realtime **presence** channel per project. The client
 * tracks itself and receives join/leave/sync events; each event refreshes the
 * list. This keeps the UI live without polling. If Realtime presence is not
 * available, the DB list still shows recent members and is refreshed on
 * visibility and reconnect.
 *
 * Lifecycle: report online when the tab is visible, idle when hidden, clear and
 * unsubscribe on unmount or leaving the project. Multiple tabs for one user
 * report and clear the same per-user row; the last clear wins, and the 90
 * second stale rule hides a gap until the next report.
 */

export function useProjectPresence(
  projectId: string | null | undefined,
  userId: string | null | undefined
) {
  const [users, setUsers] = useState<ProjectPresenceState['users']>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);

  const channelRef = useRef<import('@supabase/supabase-js').RealtimeChannel | null>(null);
  const aliveRef = useRef(true);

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
        .channel(`project-presence:${projectId}`, { config: { presence: { key: userId } } })
        .on('presence', { event: 'sync' }, () => {
          if (aliveRef.current) void load();
        })
        .on('presence', { event: 'join' }, () => {
          if (aliveRef.current) void load();
        })
        .on('presence', { event: 'leave' }, () => {
          if (aliveRef.current) void load();
        })
        .subscribe(async (subscribeStatus) => {
          if (disposed) return;
          if (subscribeStatus === 'SUBSCRIBED') {
            try {
              await channel.track({ status: document.hidden ? 'idle' : 'online' });
            } catch {
              // Retry on the next event or visibility change.
            }
          }
        });

      if (!disposed) channelRef.current = channel;
    })();

    const report = () => {
      if (disposed) return;
      void presenceService.setStatus(projectId, document.hidden ? 'idle' : 'online');
      void channelRef.current?.track({ status: document.hidden ? 'idle' : 'online' }).catch(() => {});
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
      // Best-effort clear. If the tab dies first, the 90 second stale rule hides
      // the row.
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
  }, [projectId, userId, load]);

  const setLocalStatus = useCallback(
    (next: Exclude<PresenceStatus, 'offline'>) => {
      if (!projectId) return;
      void presenceService.setStatus(projectId, next);
      void channelRef.current?.track({ status: next }).catch(() => {});
    },
    [projectId]
  );

  return { users, status, error, setLocalStatus, stalePruneMs: STALE_PRUNE_MS };
}