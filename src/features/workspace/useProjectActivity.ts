import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectActivityEvent } from '@/types/models';
import { activityService } from '@/services';
import { supabase } from '@/lib/supabase';
import { mergeActivityEvents } from './activityTimeline';

const PAGE_SIZE = 20;
const HIGHLIGHT_MS = 2400;

type ConnectionStatus = 'connecting' | 'live' | 'reconnecting';

export interface ProjectActivityState {
  events: ProjectActivityEvent[];
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  connectionStatus: ConnectionStatus;
  newEventIds: ReadonlySet<string>;
  loadMore: () => Promise<void>;
  reload: () => Promise<void>;
}

export function useProjectActivity(projectId: string): ProjectActivityState {
  const [events, setEvents] = useState<ProjectActivityEvent[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [newEventIds, setNewEventIds] = useState<ReadonlySet<string>>(new Set());

  const disposedRef = useRef(false);
  const loadedRef = useRef(false);
  const pendingSyncRef = useRef(false);
  const syncingRef = useRef(false);
  const eventsRef = useRef<ProjectActivityEvent[]>([]);
  const highlightedIdsRef = useRef<Set<string>>(new Set());
  const highlightTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const updateEvents = useCallback((next: ProjectActivityEvent[]) => {
    eventsRef.current = next;
    setEvents(next);
  }, []);

  const clearHighlightTimers = useCallback(() => {
    for (const timer of highlightTimersRef.current) clearTimeout(timer);
    highlightTimersRef.current.clear();
    highlightedIdsRef.current.clear();
  }, []);

  const markNew = useCallback((ids: string[]) => {
    const newIds = ids.filter((id) => !highlightedIdsRef.current.has(id));
    if (newIds.length === 0) return;
    for (const id of newIds) highlightedIdsRef.current.add(id);
    setNewEventIds((previous) => {
      const next = new Set(previous);
      for (const id of newIds) next.add(id);
      return next;
    });
    for (const id of newIds) {
      const timer = setTimeout(() => {
        setNewEventIds((previous) => {
          const next = new Set(previous);
          next.delete(id);
          return next;
        });
        highlightedIdsRef.current.delete(id);
        highlightTimersRef.current.delete(timer);
      }, HIGHLIGHT_MS);
      highlightTimersRef.current.add(timer);
    }
  }, []);

  const syncLatest = useCallback(async () => {
    if (disposedRef.current) return;
    if (syncingRef.current) {
      pendingSyncRef.current = true;
      return;
    }
    syncingRef.current = true;
    try {
      const result = await activityService.list(projectId, { limit: PAGE_SIZE, offset: 0 });
      if (disposedRef.current || !result.ok) return;
      const { events: merged, added } = mergeActivityEvents(eventsRef.current, result.data.events);
      if (added.length > 0) markNew(added.map((event) => event.id));
      updateEvents(merged);
      if (added.length > 0) {
        setOffset((previous) => previous + added.length);
      }
    } finally {
      syncingRef.current = false;
      if (pendingSyncRef.current) {
        pendingSyncRef.current = false;
        void syncLatest();
      }
    }
  }, [projectId, markNew, updateEvents]);

  const reload = useCallback(async () => {
    if (disposedRef.current) return;
    setStatus('loading');
    setError(null);
    loadedRef.current = false;
    const result = await activityService.list(projectId, { limit: PAGE_SIZE, offset: 0 });
    if (disposedRef.current) return;
    if (result.ok) {
      updateEvents(result.data.events);
      setHasMore(result.data.hasMore);
      setOffset(result.data.events.length);
      setStatus('ready');
      setError(null);
    } else {
      setError(result.error.message);
      setStatus('error');
    }
    loadedRef.current = true;
    if (pendingSyncRef.current) {
      pendingSyncRef.current = false;
      void syncLatest();
    }
  }, [projectId, syncLatest]);

  const loadMore = useCallback(async () => {
    if (disposedRef.current || loadingMore || !hasMore) return;
    setLoadingMore(true);
    const result = await activityService.list(projectId, { limit: PAGE_SIZE, offset });
    if (disposedRef.current) {
      setLoadingMore(false);
      return;
    }
    if (result.ok) {
      updateEvents(mergeActivityEvents(eventsRef.current, result.data.events).events);
      setHasMore(result.data.hasMore);
      setOffset((previous) => previous + result.data.events.length);
      setError(null);
    } else {
      setError(result.error.message);
    }
    setLoadingMore(false);
  }, [projectId, loadingMore, hasMore, offset, updateEvents]);

  useEffect(() => {
    disposedRef.current = false;
    loadedRef.current = false;
    pendingSyncRef.current = false;
    syncingRef.current = false;
    eventsRef.current = [];
    highlightedIdsRef.current.clear();
    setEvents([]);
    setOffset(0);
    setHasMore(false);
    setStatus('loading');
    setError(null);
    setConnectionStatus('connecting');

    if (!supabase) {
      setConnectionStatus('reconnecting');
      void reload();
      return () => {
        disposedRef.current = true;
        clearHighlightTimers();
      };
    }

    const channel = supabase
      .channel(`project-activity:${projectId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'project_activity', filter: `project_id=eq.${projectId}` },
        () => {
          if (loadedRef.current) void syncLatest();
          else pendingSyncRef.current = true;
        },
      )
      .subscribe((subscribeStatus) => {
        if (disposedRef.current) return;
        if (subscribeStatus === 'SUBSCRIBED') {
          setConnectionStatus('live');
          if (loadedRef.current) void syncLatest();
        } else if (
          subscribeStatus === 'CHANNEL_ERROR' ||
          subscribeStatus === 'TIMED_OUT' ||
          subscribeStatus === 'CLOSED'
        ) {
          setConnectionStatus('reconnecting');
        }
      });

    void reload();

    const handleOnline = () => {
      if (loadedRef.current) void syncLatest();
    };
    window.addEventListener('online', handleOnline);

    return () => {
      disposedRef.current = true;
      loadedRef.current = false;
      syncingRef.current = false;
      pendingSyncRef.current = false;
      window.removeEventListener('online', handleOnline);
      clearHighlightTimers();
      void channel.unsubscribe();
    };
  }, [projectId, reload, syncLatest, clearHighlightTimers, updateEvents]);

  return {
    events,
    status,
    error,
    hasMore,
    loadingMore,
    connectionStatus,
    newEventIds,
    loadMore,
    reload,
  };
}