import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectFile, ProjectFolder } from '@/types/models';
import { fileService, projectService } from '@/services';
import { buildTree, detectLanguage, isSameOrInside, parentPath, type TreeNode } from '@/lib/files';
import {
  applyFileMoved,
  applyRemoteFile,
  beginSave,
  completeSave,
  editBuffer,
  hasUnsavedChanges,
  isDirty,
  makeBuffer,
  markCollaborativeBuffer,
  reloadBuffer,
  type FileBuffer,
  type SaveOutcomeResult,
} from './buffers';

/** Time to wait after the last edit before a save starts. */
export const AUTOSAVE_MS = 1200;

export type ActionOutcome = { ok: true } | { ok: false; message: string };

export interface LeavePrompt {
  /** Target address for a link click, or null for browser back. */
  href: string | null;
  history: boolean;
}

interface Options {
  projectId: string;
  initialFiles: ProjectFile[];
  initialFolders: ProjectFolder[];
  canEdit: boolean;
  onFilesChanged(files: ProjectFile[], folders: ProjectFolder[]): void;
}

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path.localeCompare(b.path);
}

function failure(message: string): ActionOutcome {
  return { ok: false, message };
}

/**
 * Owns the editor state for one project: the file list, the tree, open tabs,
 * buffers, autosave, conflict handling and the leave-warning.
 *
 * Persistence lives in fileService. This hook never calls Supabase directly.
 */
export function useWorkspaceFiles({ projectId, initialFiles, initialFolders, canEdit, onFilesChanged }: Options) {
  const [files, setFilesState] = useState<ProjectFile[]>(initialFiles);
  const [folders, setFoldersState] = useState<ProjectFolder[]>(initialFolders);
  const [tabs, setTabs] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [buffers, setBuffersState] = useState<Record<string, FileBuffer>>({});
  const [leavePrompt, setLeavePrompt] = useState<LeavePrompt | null>(null);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);

  const filesRef = useRef(files);
  const foldersRef = useRef(folders);
  const buffersRef = useRef(buffers);
  const tabsRef = useRef(tabs);
  const activeIdRef = useRef(activeId);
  const canEditRef = useRef(canEdit);
  const inflightRef = useRef<Record<string, Promise<boolean> | undefined>>({});
  const bypassRef = useRef(false);
  const retryCountsRef = useRef<Record<string, number>>({});
  const MAX_SAVE_RETRIES = 5;
  const restoringRef = useRef(false);
  const onFilesChangedRef = useRef(onFilesChanged);

  canEditRef.current = canEdit;
  activeIdRef.current = activeId;
  onFilesChangedRef.current = onFilesChanged;

  const setFiles = useCallback((updater: (prev: ProjectFile[]) => ProjectFile[]) => {
    const next = updater(filesRef.current);
    filesRef.current = next;
    setFilesState(next);
  }, []);

  const setFolders = useCallback((updater: (prev: ProjectFolder[]) => ProjectFolder[]) => {
    const next = updater(foldersRef.current);
    foldersRef.current = next;
    setFoldersState(next);
  }, []);

  const setTabsBoth = useCallback((updater: (prev: string[]) => string[]) => {
    const next = updater(tabsRef.current);
    tabsRef.current = next;
    setTabs(next);
  }, []);

  const setBuffers = useCallback((updater: (prev: Record<string, FileBuffer>) => Record<string, FileBuffer>) => {
    const next = updater(buffersRef.current);
    buffersRef.current = next;
    setBuffersState(next);
  }, []);

  const setBuffer = useCallback(
    (fileId: string, updater: (buffer: FileBuffer) => FileBuffer) => {
      setBuffers((prev) => {
        const current = prev[fileId];
        if (!current) return prev;
        const next = updater(current);
        if (next === current) return prev;
        return { ...prev, [fileId]: next };
      });
    },
    [setBuffers],
  );

  useEffect(() => {
    onFilesChangedRef.current(files, folders);
  }, [files, folders]);

  const refreshTree = useCallback(async (): Promise<void> => {
    const result = await projectService.get(projectId);
    if (!result.ok || !result.data) return;
    const nextFiles = result.data.files;
    const nextFolders = result.data.folders;
    filesRef.current = nextFiles;
    foldersRef.current = nextFolders;
    setFilesState(nextFiles);
    setFoldersState(nextFolders);
  }, [projectId]);

  const openFile = useCallback(
    (fileId: string) => {
      const file = filesRef.current.find((item) => item.id === fileId);
      if (!file) return;
      setTabsBoth((prev) => (prev.includes(fileId) ? prev : [...prev, fileId]));
      setActiveId(fileId);
      setBuffers((prev) => (prev[fileId] ? prev : { ...prev, [fileId]: makeBuffer(file) }));
    },
    [setBuffers, setTabsBoth],
  );

  const closeTab = useCallback(
    (fileId: string) => {
      const currentTabs = tabsRef.current;
      const index = currentTabs.indexOf(fileId);
      const nextTabs = currentTabs.filter((id) => id !== fileId);
      setTabsBoth(() => nextTabs);
      setBuffers((prev) => {
        if (!prev[fileId]) return prev;
        const next = { ...prev };
        delete next[fileId];
        return next;
      });
      if (activeIdRef.current === fileId) {
        const fallback = nextTabs[Math.min(index, nextTabs.length - 1)] ?? null;
        setActiveId(fallback);
      }
    },
    [setBuffers, setTabsBoth],
  );

  const setContent = useCallback(
    (fileId: string, content: string) => {
      if (!canEditRef.current) return;
      retryCountsRef.current[fileId] = 0;
      setBuffer(fileId, (buffer) => editBuffer(buffer, content));
    },
    [setBuffer],
  );

  /**
   * Keep a read-only buffer in step with the shared editor text. Viewers never
   * save, so this updates the snapshot without marking the tab dirty.
   */
  const setReadOnlyContent = useCallback(
    (fileId: string, content: string) => {
      setBuffer(fileId, (buffer) => {
        if (buffer.content === content && !buffer.collaborative) return buffer;
        return {
          ...buffer,
          content,
          savedContent: content,
          status: 'saved',
          error: null,
          conflict: null,
          collaborative: false,
        };
      });
    },
    [setBuffer],
  );

  /**
   * Mirror collaborative Yjs text into the open buffer without treating it as
   * a legacy file save. Legacy autosave must not compete with durable Yjs state.
   */
  const setCollaborativeContent = useCallback(
    (fileId: string, content: string) => {
      setBuffer(fileId, (buffer) => {
        if (buffer.content === content && buffer.collaborative) return buffer;
        return {
          ...buffer,
          content,
          savedContent: content,
          status: 'saved',
          error: null,
          conflict: null,
          collaborative: true,
        };
      });
    },
    [setBuffer],
  );

  const markCollaborative = useCallback(
    (fileId: string) => {
      setBuffer(fileId, (buffer) => markCollaborativeBuffer(buffer));
    },
    [setBuffer],
  );

  const doSave = useCallback(
    async (fileId: string, options: { overwrite?: boolean } = {}): Promise<boolean> => {
      const buffer = buffersRef.current[fileId];
      if (!buffer) return true;
      // Collaborative files are persisted through Yjs, never save_file.
      if (buffer.collaborative) return true;
      if (!canEditRef.current) return false;
      if (buffer.status === 'conflict' && !options.overwrite) return false;
      if (buffer.status === 'saved' && !isDirty(buffer)) return true;

      const started = beginSave(buffer, options);
      if (!started) return buffer.status !== 'conflict';
      setBuffer(fileId, () => started.buffer);

      const result = await fileService.saveFile(fileId, started.snapshot.content, started.snapshot.expectedRevision);
      let outcome: SaveOutcomeResult;
      if (!result.ok) {
        outcome = { kind: 'error', message: result.error.message };
      } else if (result.data.kind === 'conflict') {
        outcome = {
          kind: 'conflict',
          currentRevision: result.data.currentRevision,
          currentContent: result.data.currentContent,
          currentUpdatedAt: result.data.currentUpdatedAt,
        };
      } else {
        outcome = { kind: 'saved', revision: result.data.revision, updatedAt: result.data.updatedAt };
      }

      // The tab may have been closed or reloaded while the request ran.
      const current = buffersRef.current[fileId];
      if (!current) return outcome.kind === 'saved';
      const next = completeSave(current, started.snapshot, outcome);
      setBuffer(fileId, () => next);

      if (outcome.kind === 'saved') {
        retryCountsRef.current[fileId] = 0;
        const savedContent = started.snapshot.content;
        setFiles((prev) =>
          prev.map((file) =>
            file.id === fileId && file.revision !== next.revision
              ? { ...file, content: savedContent, revision: next.revision, updatedAt: outcome.updatedAt }
              : file,
          ),
        );
      } else if (outcome.kind === 'error') {
        retryCountsRef.current[fileId] = (retryCountsRef.current[fileId] ?? 0) + 1;
      }
      return next.status === 'saved';
    },
    [setBuffer, setFiles],
  );

  /** Save one file now. Never starts a second request for the same file. */
  const saveFile = useCallback(
    (fileId: string, options: { overwrite?: boolean } = {}): Promise<boolean> => {
      const running = inflightRef.current[fileId];
      if (!options.overwrite && running) return running;
      const task = doSave(fileId, options).finally(() => {
        if (inflightRef.current[fileId] === task) inflightRef.current[fileId] = undefined;
      });
      inflightRef.current[fileId] = task;
      return task;
    },
    [doSave],
  );

  // Autosave: one timer per file that needs saving. Failed saves retry with
  // backoff a limited number of times, then stop until the user edits again.
  const pendingKey = useMemo(
    () =>
      Object.values(buffers)
        .filter(
          (buffer) =>
            buffer.status === 'dirty' ||
            (buffer.status === 'error' && (retryCountsRef.current[buffer.fileId] ?? 0) < MAX_SAVE_RETRIES),
        )
        .map((buffer) => `${buffer.fileId}:${retryCountsRef.current[buffer.fileId] ?? 0}`)
        .sort()
        .join(','),
    [buffers],
  );
  const saveFileRef = useRef(saveFile);
  saveFileRef.current = saveFile;

  useEffect(() => {
    if (!canEdit || !pendingKey) return;
    const pendingBuffers = Object.values(buffers).filter(
      (buffer) =>
        buffer.status === 'dirty' ||
        (buffer.status === 'error' && (retryCountsRef.current[buffer.fileId] ?? 0) < MAX_SAVE_RETRIES),
    );
    const timers = pendingBuffers.map((buffer) => {
      const retries = retryCountsRef.current[buffer.fileId] ?? 0;
      const delay = buffer.status === 'error' ? Math.min(AUTOSAVE_MS * 2 ** retries, 30000) : AUTOSAVE_MS;
      return window.setTimeout(() => {
        void saveFileRef.current(buffer.fileId);
      }, delay);
    });
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [pendingKey, canEdit, buffers]);

  // Manual save: Ctrl+S or Cmd+S anywhere in the workspace.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      const id = activeIdRef.current;
      if (!id) return;
      const buffer = buffersRef.current[id];
      if (!buffer) return;
      if (!canEditRef.current) return;
      if (buffer.status === 'conflict') return;
      void saveFileRef.current(id);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const reloadFromServer = useCallback(
    async (fileId: string): Promise<ActionOutcome> => {
      const result = await projectService.get(projectId);
      if (!result.ok || !result.data) {
        return failure(result.ok ? 'The project could not be reloaded. Try again.' : result.error.message);
      }
      const serverFile = result.data.files.find((file) => file.id === fileId);
      if (!serverFile) {
        return failure('This file no longer exists in the project.');
      }
      setFiles(() => result.data!.files);
      setFolders(() => result.data!.folders);
      setBuffer(fileId, (buffer) => reloadBuffer(buffer, serverFile));
      return { ok: true };
    },
    [projectId, setBuffer, setFiles, setFolders],
  );

  const overwriteWithMine = useCallback(
    async (fileId: string): Promise<ActionOutcome> => {
      const saved = await saveFile(fileId, { overwrite: true });
      if (saved) return { ok: true };
      const buffer = buffersRef.current[fileId];
      return failure(buffer?.error ?? (buffer?.status === 'conflict' ? 'The file changed again on the server. Reload it and merge your edits.' : 'The file could not be saved. Try again.'));
    },
    [saveFile],
  );

  const createFile = useCallback(
    async (path: string, content = ''): Promise<ActionOutcome> => {
      const result = await fileService.createFile(projectId, path, content);
      if (!result.ok) return failure(result.error.message);
      const newFile: ProjectFile = {
        id: result.data.fileId,
        path: result.data.path,
        language: result.data.language,
        content,
        revision: result.data.revision,
        updatedAt: result.data.updatedAt,
      };
      setFiles((prev) => [...prev.filter((file) => file.id !== newFile.id), newFile].sort(byPath));
      // The server also creates the parent folders. Reload to get their ids.
      void refreshTree();
      openFile(newFile.id);
      return { ok: true };
    },
    [openFile, projectId, refreshTree, setFiles],
  );

  const createFolder = useCallback(
    async (path: string): Promise<ActionOutcome> => {
      const result = await fileService.createFolder(projectId, path);
      if (!result.ok) return failure(result.error.message);
      await refreshTree();
      return { ok: true };
    },
    [projectId, refreshTree],
  );

  const renameFile = useCallback(
    async (fileId: string, newPath: string): Promise<ActionOutcome> => {
      const result = await fileService.renameFile(fileId, newPath);
      if (!result.ok) return failure(result.error.message);
      const change = result.data;
      const serverFile = filesRef.current.find((file) => file.id === fileId);
      const oldPath = serverFile?.path ?? newPath;
      setFiles((prev) =>
        prev
          .map((file) =>
            file.id === fileId
              ? { ...file, path: change.path, language: change.language, content: change.content, revision: change.revision, updatedAt: change.updatedAt }
              : file,
          )
          .sort(byPath),
      );
      setBuffer(fileId, (buffer) =>
        applyFileMoved(buffer, {
          path: change.path,
          language: change.language,
          revision: change.revision,
          updatedAt: change.updatedAt,
          content: change.content,
        }),
      );
      if (oldPath !== change.path) void refreshTree();
      return { ok: true };
    },
    [refreshTree, setBuffer, setFiles],
  );

  const renameFolder = useCallback(
    async (folderId: string, newPath: string): Promise<ActionOutcome> => {
      const result = await fileService.renameFolder(folderId, newPath);
      if (!result.ok) return failure(result.error.message);
      await refreshTree();
      const refreshed = filesRef.current;
      setBuffers((prev) => {
        const next = { ...prev };
        for (const id of Object.keys(next)) {
          const file = refreshed.find((item) => item.id === id);
          if (!file) {
            delete next[id];
            continue;
          }
          const buffer = next[id];
          if (file.path !== buffer.path || file.revision !== buffer.revision) {
            next[id] = applyFileMoved(buffer, {
              path: file.path,
              language: file.language,
              revision: file.revision,
              updatedAt: file.updatedAt,
              content: file.content,
            });
          }
        }
        return next;
      });
      return { ok: true };
    },
    [refreshTree, setBuffers],
  );

  /** Remove files from the list, the tabs and the buffers. */
  const dropFileIds = useCallback(
    (ids: Set<string>) => {
      if (ids.size === 0) return;
      setFiles((prev) => prev.filter((file) => !ids.has(file.id)));
      const currentTabs = tabsRef.current;
      const activeBefore = activeIdRef.current;
      const remainingTabs = currentTabs.filter((id) => !ids.has(id));
      if (remainingTabs.length !== currentTabs.length) {
        setTabsBoth(() => remainingTabs);
        if (activeBefore && ids.has(activeBefore)) {
          const index = currentTabs.indexOf(activeBefore);
          setActiveId(remainingTabs[Math.min(index, remainingTabs.length - 1)] ?? null);
        }
      }
      setBuffers((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of ids) {
          if (id in next) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [setBuffers, setFiles, setTabsBoth],
  );

  const deleteFile = useCallback(
    async (fileId: string): Promise<ActionOutcome> => {
      const result = await fileService.deleteFile(fileId);
      if (!result.ok) return failure(result.error.message);
      dropFileIds(new Set([fileId]));
      void refreshTree();
      return { ok: true };
    },
    [dropFileIds, refreshTree],
  );

  const deleteFolder = useCallback(
    async (folderId: string): Promise<ActionOutcome> => {
      const folder = foldersRef.current.find((item) => item.id === folderId);
      // Collect the ids before the refresh: after it these files are gone from the list.
      const removedIds = new Set(
        folder
          ? filesRef.current.filter((file) => isSameOrInside(file.path, folder.path)).map((file) => file.id)
          : [],
      );
      const result = await fileService.deleteFolder(folderId);
      if (!result.ok) return failure(result.error.message);
      await refreshTree();
      dropFileIds(removedIds);
      return { ok: true };
    },
    [dropFileIds, refreshTree],
  );

  /** Called when the tree shows something newer than the open buffers. */
  const syncFromServer = useCallback(
    async (): Promise<ActionOutcome> => {
      await refreshTree();
      const refreshed = filesRef.current;
      setBuffers((prev) => {
        const next = { ...prev };
        for (const id of Object.keys(next)) {
          const file = refreshed.find((item) => item.id === id);
          if (!file) {
            delete next[id];
            continue;
          }
          const buffer = next[id];
          if (file.path !== buffer.path || file.revision !== buffer.revision || file.content !== buffer.savedContent) {
            next[id] = applyRemoteFile(buffer, file);
          }
        }
        return next;
      });
      const available = new Set(refreshed.map((file) => file.id));
      const nextTabs = tabsRef.current.filter((id) => available.has(id));
      if (nextTabs.length !== tabsRef.current.length) {
        setTabsBoth(() => nextTabs);
        if (activeIdRef.current && !available.has(activeIdRef.current)) {
          setActiveId(nextTabs[nextTabs.length - 1] ?? null);
        }
      }
      return { ok: true };
    },
    [refreshTree, setBuffers, setTabsBoth],
  );

  // ---------------------------------------------------------------
  // Protecting unsaved work when leaving the workspace
  // ---------------------------------------------------------------

  const hasUnsaved = useMemo(() => Object.values(buffers).some(hasUnsavedChanges), [buffers]);
  const hasUnsavedRef = useRef(hasUnsaved);
  hasUnsavedRef.current = hasUnsaved;

  useEffect(() => {
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (!hasUnsavedRef.current || bypassRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (!hasUnsavedRef.current || bypassRef.current) return;
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(target instanceof HTMLAnchorElement)) return;
      if (target.target && target.target !== '_self') return;
      if (target.hasAttribute('download')) return;
      const href = target.getAttribute('href') ?? '';
      if (!href || href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href)) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaveError(null);
      setLeavePrompt({ href: target.href, history: false });
    }
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  useEffect(() => {
    function onPopState() {
      if (bypassRef.current) {
        bypassRef.current = false;
        return;
      }
      if (restoringRef.current) {
        restoringRef.current = false;
        return;
      }
      if (!hasUnsavedRef.current) return;
      restoringRef.current = true;
      window.history.go(1);
      setLeaveError(null);
      setLeavePrompt({ href: null, history: true });
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const cancelLeave = useCallback(() => {
    setLeavePrompt(null);
    setLeaveError(null);
  }, []);

  const leaveWithoutSaving = useCallback(() => {
    const prompt = leavePrompt;
    if (!prompt) return;
    bypassRef.current = true;
    setLeavePrompt(null);
    setLeaveError(null);
    if (prompt.history) {
      window.history.back();
    } else if (prompt.href) {
      window.location.assign(prompt.href);
    }
  }, [leavePrompt]);

  const saveAndLeave = useCallback(async () => {
    const prompt = leavePrompt;
    if (!prompt) return;
    setLeaving(true);
    setLeaveError(null);
    const pending = Object.values(buffersRef.current).filter(hasUnsavedChanges);
    let allSaved = true;
    for (const buffer of pending) {
      if (buffer.status === 'conflict') {
        allSaved = false;
        continue;
      }
      const saved = await saveFileRef.current(buffer.fileId);
      if (!saved) allSaved = false;
    }
    setLeaving(false);
    if (!allSaved) {
      setLeaveError('One or more files could not be saved. Check your connection, resolve any conflict, then try again.');
      return;
    }
    leaveWithoutSaving();
  }, [leavePrompt, leaveWithoutSaving]);

  const tree = useMemo(() => buildTree(files, folders), [files, folders]);
  const tabFiles = useMemo(
    () =>
      tabs
        .map((id) => {
          const buffer = buffers[id];
          if (buffer) return { id, path: buffer.path, language: buffer.language };
          const file = files.find((item) => item.id === id);
          return file ? { id, path: file.path, language: file.language } : null;
        })
        .filter((item): item is { id: string; path: string; language: string } => item !== null),
    [tabs, buffers, files],
  );
  const activeBuffer = activeId ? buffers[activeId] ?? null : null;

  return {
    files,
    folders,
    tree,
    tabs: tabFiles,
    activeId,
    activeBuffer,
    getBuffer: (fileId: string): FileBuffer | null => buffers[fileId] ?? null,
    hasUnsaved,
    canEdit,
    openFile,
    closeTab,
    selectTab: setActiveId,
    setContent,
    setReadOnlyContent,
    setCollaborativeContent,
    markCollaborative,
    saveFile,
    reloadFromServer,
    overwriteWithMine,
    createFile,
    createFolder,
    renameFile,
    renameFolder,
    deleteFile,
    deleteFolder,
    syncFromServer,
    leavePrompt,
    leaveError,
    leaving,
    cancelLeave,
    leaveWithoutSaving,
    saveAndLeave,
  };
}

export type WorkspaceFilesApi = ReturnType<typeof useWorkspaceFiles>;

/** Path shown when a new entry is created from the tree. */
export function suggestedFolder(activePath: string | null): string {
  return activePath ? parentPath(activePath) : '';
}

/** New file gets a short starter line so the editor is not blank. */
export function starterContent(path: string): string {
  const language = detectLanguage(path);
  if (language === 'Markdown') return `# ${path.split('/').pop()?.replace(/\.(md|markdown)$/i, '') ?? 'README'}\n`;
  return '';
}

export type { TreeNode };
