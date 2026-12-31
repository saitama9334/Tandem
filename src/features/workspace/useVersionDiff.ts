import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectVersionSummary } from '@/types/models';
import { versionService } from '@/services';
import { classifyFileChanges, checkVersionCompatibility, type FileChange, type FileChangeStatus } from './versionDiff';
import { diffLines, type DiffLine } from '@/lib/diff';

export interface VersionDiffState {
  versions: ProjectVersionSummary[];
  baseId: string | null;
  compareId: string | null;
  setBaseId: (id: string | null) => void;
  setCompareId: (id: string | null) => void;
  baseVersion: ProjectVersionSummary | null;
  compareVersion: ProjectVersionSummary | null;
  compatibilityError: string | null;
  changesStatus: 'idle' | 'loading' | 'ready' | 'error';
  changesError: string | null;
  changes: FileChange[] | null;
  categoryFilter: FileChangeStatus | 'all';
  setCategoryFilter: (value: FileChangeStatus | 'all') => void;
  filteredChanges: FileChange[];
  selectedPath: string | null;
  selectedChange: FileChange | null;
  selectFile: (change: FileChange) => void;
  contentStatus: 'idle' | 'loading' | 'ready' | 'error';
  contentError: string | null;
  baseContent: string | null;
  compareContent: string | null;
  baseLanguage: string;
  compareLanguage: string;
  baseMissing: boolean;
  compareMissing: boolean;
  diff: DiffLine[] | null;
  diffTooLarge: boolean;
}

export function useVersionDiff(versions: ProjectVersionSummary[]): VersionDiffState {
  const [baseId, setBaseIdState] = useState<string | null>(null);
  const [compareId, setCompareIdState] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<FileChangeStatus | 'all'>('all');
  const [changesStatus, setChangesStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [changesError, setChangesError] = useState<string | null>(null);
  const [changes, setChanges] = useState<FileChange[] | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [contentStatus, setContentStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [contentError, setContentError] = useState<string | null>(null);
  const [baseContent, setBaseContent] = useState<string | null>(null);
  const [compareContent, setCompareContent] = useState<string | null>(null);
  const [baseLanguage, setBaseLanguage] = useState<string>('Plain text');
  const [compareLanguage, setCompareLanguage] = useState<string>('Plain text');
  const [baseMissing, setBaseMissing] = useState(false);
  const [compareMissing, setCompareMissing] = useState(false);
  const [diff, setDiff] = useState<DiffLine[] | null>(null);
  const [diffTooLarge, setDiffTooLarge] = useState(false);

  const changesReqRef = useRef(0);
  const contentReqRef = useRef(0);

  const baseVersion = versions.find((v) => v.id === baseId) ?? null;
  const compareVersion = versions.find((v) => v.id === compareId) ?? null;

  const compatibilityError =
    baseVersion && compareVersion
      ? checkVersionCompatibility(baseVersion, compareVersion).reason
      : null;

  // Reset dependent state when pair changes.
  useEffect(() => {
    setChanges(null);
    setChangesStatus('idle');
    setChangesError(null);
    setSelectedPath(null);
    setContentStatus('idle');
    setContentError(null);
    setBaseContent(null);
    setCompareContent(null);
    setDiff(null);
    setDiffTooLarge(false);
    setCategoryFilter('all');
  }, [baseId, compareId]);

  // Load file metadata for both versions and classify.
  useEffect(() => {
    if (!baseId || !compareId || !baseVersion || !compareVersion) return;
    if (compatibilityError) return;
    const reqId = ++changesReqRef.current;
    setChangesStatus('loading');
    setChangesError(null);
    void (async () => {
      const [baseRes, compareRes] = await Promise.all([
        versionService.get(baseId),
        versionService.get(compareId),
      ]);
      if (reqId !== changesReqRef.current) return;
      if (!baseRes.ok || !compareRes.ok) {
        const failed = baseRes.ok ? compareRes : baseRes;
        setChangesError(failed.ok ? 'Could not load version details.' : failed.error.message);
        setChangesStatus('error');
        return;
      }
      const classified = classifyFileChanges(baseRes.data.files, compareRes.data.files);
      setChanges(classified);
      setChangesStatus('ready');
    })();
  }, [baseId, compareId, baseVersion, compareVersion, compatibilityError]);

  const filteredChanges = (changes ?? []).filter((c) =>
    categoryFilter === 'all' ? true : c.status === categoryFilter,
  );

  const selectedChange = (changes ?? []).find((c) => c.path === selectedPath) ?? null;

  const setBaseId = useCallback((id: string | null) => {
    setBaseIdState(id);
  }, []);
  const setCompareId = useCallback((id: string | null) => {
    setCompareIdState(id);
  }, []);

  // Load contents for the selected file.
  const selectFile = useCallback((change: FileChange) => {
    setSelectedPath(change.path);
  }, []);

  useEffect(() => {
    if (!selectedPath || !selectedChange || !baseId || !compareId) return;
    const reqId = ++contentReqRef.current;
    setContentStatus('loading');
    setContentError(null);
    setBaseContent(null);
    setCompareContent(null);
    setDiff(null);
    setDiffTooLarge(false);

    const basePath =
      selectedChange.status === 'added'
        ? null
        : selectedChange.oldPath ?? selectedChange.path;
    const comparePath =
      selectedChange.status === 'deleted'
        ? null
        : selectedChange.newPath ?? selectedChange.path;

    void (async () => {
      const [baseRes, compareRes] = await Promise.all([
        basePath ? versionService.getFileContent(baseId, basePath) : Promise.resolve({ ok: true as const, data: null }),
        comparePath ? versionService.getFileContent(compareId, comparePath) : Promise.resolve({ ok: true as const, data: null }),
      ]);
      if (reqId !== contentReqRef.current) return;
      if (!baseRes.ok || !compareRes.ok) {
        const failed = baseRes.ok ? compareRes : baseRes;
        setContentError(failed.ok ? 'Could not load file contents.' : failed.error.message);
        setContentStatus('error');
        return;
      }
      const base = baseRes.data;
      const compare = compareRes.data;
      setBaseMissing(base === null && basePath !== null);
      setCompareMissing(compare === null && comparePath !== null);
      const baseText = base?.content ?? '';
      const compareText = compare?.content ?? '';
      setBaseLanguage(base?.language ?? selectedChange.language ?? 'Plain text');
      setCompareLanguage(compare?.language ?? selectedChange.language ?? 'Plain text');
      setBaseContent(baseText);
      setCompareContent(compareText);
      const computed = diffLines(baseText, compareText);
      if (computed === null) {
        setDiffTooLarge(true);
        setDiff(null);
      } else {
        setDiff(computed);
        setDiffTooLarge(false);
      }
      setContentStatus('ready');
    })();
  }, [selectedPath, selectedChange, baseId, compareId]);

  return {
    versions,
    baseId,
    compareId,
    setBaseId,
    setCompareId,
    baseVersion,
    compareVersion,
    compatibilityError,
    changesStatus,
    changesError,
    changes,
    categoryFilter,
    setCategoryFilter,
    filteredChanges,
    selectedPath,
    selectedChange,
    selectFile,
    contentStatus,
    contentError,
    baseContent,
    compareContent,
    baseLanguage,
    compareLanguage,
    baseMissing,
    compareMissing,
    diff,
    diffTooLarge,
  };
}