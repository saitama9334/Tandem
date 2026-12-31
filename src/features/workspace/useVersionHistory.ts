import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectVersionDetail, ProjectVersionSummary, VersionFilter } from '@/types/models';
import { versionService } from '@/services';

const PAGE_SIZE = 20;

export interface VersionHistoryState {
  versions: ProjectVersionSummary[];
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  filter: VersionFilter;
  hasMore: boolean;
  loadingMore: boolean;
  selectedId: string | null;
  detail: ProjectVersionDetail | null;
  detailStatus: 'idle' | 'loading' | 'ready' | 'error';
  detailError: string | null;
  updating: boolean;
  updateError: string | null;
  setFilter: (filter: VersionFilter) => void;
  loadMore: () => Promise<void>;
  reload: () => Promise<void>;
  select: (versionId: string) => Promise<void>;
  clearSelection: () => void;
  updateMetadata: (title: string, description: string) => Promise<boolean>;
}

export function useVersionHistory(projectId: string): VersionHistoryState {
  const [versions, setVersions] = useState<ProjectVersionSummary[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilterState] = useState<VersionFilter>('all');
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProjectVersionDetail | null>(null);
  const [detailStatus, setDetailStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [detailError, setDetailError] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const requestIdRef = useRef(0);
  const detailRequestIdRef = useRef(0);

  const load = useCallback(async (nextFilter: VersionFilter, nextOffset: number, append: boolean) => {
    const requestId = ++requestIdRef.current;
    if (!append) {
      setStatus('loading');
      setError(null);
    } else {
      setLoadingMore(true);
    }

    const result = await versionService.list(projectId, {
      filter: nextFilter,
      limit: PAGE_SIZE,
      offset: nextOffset,
    });

    if (requestId !== requestIdRef.current) return;

    if (result.ok) {
      setVersions((previous) => (append ? [...previous, ...result.data.versions] : result.data.versions));
      setHasMore(result.data.hasMore);
      setOffset(nextOffset + result.data.versions.length);
      setStatus('ready');
      setError(null);
    } else {
      setError(result.error.message);
      if (!append) setStatus('error');
    }
    setLoadingMore(false);
  }, [projectId]);

  const reload = useCallback(async () => {
    setOffset(0);
    await load(filter, 0, false);
  }, [filter, load]);

  const setFilter = useCallback((nextFilter: VersionFilter) => {
    setFilterState(nextFilter);
    setVersions([]);
    setOffset(0);
    setHasMore(false);
    setSelectedId(null);
    setDetail(null);
    setDetailStatus('idle');
    setDetailError(null);
    void load(nextFilter, 0, false);
  }, [load]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    await load(filter, offset, true);
  }, [filter, hasMore, loadingMore, load, offset]);

  const select = useCallback(async (versionId: string) => {
    const requestId = ++detailRequestIdRef.current;
    setSelectedId(versionId);
    setDetail(null);
    setDetailStatus('loading');
    setDetailError(null);
    setUpdateError(null);

    const result = await versionService.get(versionId);
    if (requestId !== detailRequestIdRef.current) return;
    if (result.ok) {
      setDetail(result.data);
      setDetailStatus('ready');
    } else {
      setDetailError(result.error.message);
      setDetailStatus('error');
    }
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedId(null);
    setDetail(null);
    setDetailStatus('idle');
    setDetailError(null);
    setUpdateError(null);
  }, []);

  const updateMetadata = useCallback(async (title: string, description: string) => {
    if (!selectedId || !detail) return false;
    setUpdating(true);
    setUpdateError(null);
    const result = await versionService.updateMetadata(selectedId, title, description);
    setUpdating(false);
    if (!result.ok) {
      setUpdateError(result.error.message);
      return false;
    }
    setDetail((previous) => (previous ? { ...previous, title: title.trim(), description: description.trim() } : previous));
    setVersions((previous) =>
      previous.map((version) =>
        version.id === selectedId ? { ...version, title: title.trim(), description: description.trim() } : version,
      ),
    );
    return true;
  }, [detail, selectedId]);

  useEffect(() => {
    setVersions([]);
    setOffset(0);
    setHasMore(false);
    setSelectedId(null);
    setDetail(null);
    setDetailStatus('idle');
    setDetailError(null);
    void load(filter, 0, false);
    return () => {
      requestIdRef.current += 1;
      detailRequestIdRef.current += 1;
    };
  }, [projectId, load]);

  return {
    versions,
    status,
    error,
    filter,
    hasMore,
    loadingMore,
    selectedId,
    detail,
    detailStatus,
    detailError,
    updating,
    updateError,
    setFilter,
    loadMore,
    reload,
    select,
    clearSelection,
    updateMetadata,
  };
}
