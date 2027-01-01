import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckSquare,
  Code2,
  FileText,
  PencilLine,
  Play,
  Plus,
  RotateCw,
  Sparkles,
  SquareTerminal,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import type { MembershipRole, Project, ProjectFile, ProjectFolder, User } from '@/types/models';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  EmptyState,
  Input,
  Modal,
  type BadgeTone,
} from '@/components/ui';
import { cn } from '@/lib/cn';
import { supabase } from '@/lib/supabase';
import { formatDate } from '@/lib/format';
import {
  MAX_EDITABLE_CHARS,
  descendantsOf,
  isSameOrInside,
  joinPath,
  parentPath,
  pathConflict,
  validateEntryName,
  validateEntryPath,
} from '@/lib/files';
import { CodeEditor } from './files/CodeEditor';
import { CollaboratorsInFile } from './collaboration/CollaboratorsInFile';
import { useEditorCollaboration } from './collaboration/useEditorCollaboration';
import { FileTree, type TreeTarget } from './files/FileTree';
import { hasUnsavedChanges, statusLabel, type FileBuffer } from './files/buffers';
import { useWorkspaceFiles } from './files/useWorkspaceFiles';

interface FilesPanelProps {
  project: Project;
  user: User | null;
  onFilesChanged(files: ProjectFile[], folders: ProjectFolder[]): void;
  onUnsavedChanges?(hasUnsaved: boolean): void;
}

type EntryDialog =
  | { mode: 'new-file'; folder: string }
  | { mode: 'new-folder'; folder: string }
  | { mode: 'rename'; target: TreeTarget };

const roleLabels: Record<MembershipRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  viewer: 'Viewer',
};

const plannedTools = [
  { label: 'Terminal', icon: SquareTerminal },
  { label: 'Run & preview', icon: Play },
  { label: 'Collaboration', icon: Users },
  { label: 'Review & approval', icon: CheckSquare },
  { label: 'AI help', icon: Sparkles },
];

const STATUS_TONES: Record<FileBuffer['status'], BadgeTone> = {
  saved: 'neutral',
  dirty: 'warn',
  saving: 'info',
  error: 'danger',
  conflict: 'danger',
};

function formatTime(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function FilesPanel({ project, user, onFilesChanged, onUnsavedChanges }: FilesPanelProps) {
  const canEdit = project.role !== 'viewer';
  const api = useWorkspaceFiles({
    projectId: project.id,
    initialFiles: project.files,
    initialFolders: project.folders,
    canEdit,
    onFilesChanged,
  });

  useEffect(() => {
    onUnsavedChanges?.(api.hasUnsaved);
  }, [api.hasUnsaved, onUnsavedChanges]);

  const [entryDialog, setEntryDialog] = useState<EntryDialog | null>(null);
  const [entryName, setEntryName] = useState('');
  const [entryFieldError, setEntryFieldError] = useState<string | null>(null);
  const [entryFormError, setEntryFormError] = useState<string | null>(null);
  const [entryBusy, setEntryBusy] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<TreeTarget | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [closeTarget, setCloseTarget] = useState<string | null>(null);
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);

  const [mobilePane, setMobilePane] = useState<'files' | 'code' | 'tools'>('files');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [versionDialog, setVersionDialog] = useState(false);
  const [versionTitle, setVersionTitle] = useState('');
  const [versionDescription, setVersionDescription] = useState('');
  const [versionScope, setVersionScope] = useState<'project' | 'file'>('project');
  const [versionBusy, setVersionBusy] = useState(false);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [versionSuccess, setVersionSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (entryDialog) {
      setEntryFieldError(null);
      setEntryFormError(null);
      setEntryBusy(false);
    }
  }, [entryDialog]);

  const activeBuffer = api.activeBuffer;
  const activeFile = activeBuffer ? api.files.find((file) => file.id === activeBuffer.fileId) ?? null : null;
  const activeHasUnsaved = activeBuffer ? hasUnsavedChanges(activeBuffer) : false;
  const tooLarge = activeBuffer ? activeBuffer.content.length > MAX_EDITABLE_CHARS : false;
  const collaboration = useEditorCollaboration({
    projectId: project.id,
    fileId: activeBuffer && activeFile ? activeBuffer.fileId : null,
    canEdit,
    user,
    members: project.members,
    seedContent: activeFile?.content ?? '',
  });
  const collabActive = collaboration.binding !== null;

  useEffect(() => {
    if (collabActive && activeBuffer) {
      api.markCollaborative(activeBuffer.fileId);
    }
  }, [collabActive, activeBuffer?.fileId, api]);
  const collabPending =
    collaboration.status === 'connecting' ||
    collaboration.status === 'unauthorized' ||
    collaboration.status === 'recovery_required' ||
    collaboration.status === 'persistence_unavailable';
  const readOnlyEditor = !canEdit || tooLarge || collabPending;
  const durabilityLabel = !canEdit
    ? 'Read-only'
    : collaboration.durability === 'pending_sync'
      ? 'Pending sync'
      : collaboration.durability === 'awaiting_durable'
        ? 'Awaiting durable save'
        : collaboration.durability === 'durably_saved'
          ? 'Durably saved'
          : collaboration.durability === 'unavailable'
            ? 'Durable save unavailable'
            : collaboration.durability === 'recovery_required'
              ? 'Recovery required'
              : collaboration.durability === 'unauthorized'
                ? 'Access ended'
                : 'Not connected';
  const durabilityTone: BadgeTone = !canEdit
    ? 'neutral'
    : collaboration.durability === 'pending_sync'
      ? 'warn'
      : collaboration.durability === 'awaiting_durable'
        ? 'info'
        : collaboration.durability === 'durably_saved'
          ? 'neutral'
          : collaboration.durability === 'unavailable' ||
              collaboration.durability === 'recovery_required' ||
              collaboration.durability === 'unauthorized'
            ? 'danger'
            : 'outline';
  const showDurabilityBadge =
    collabActive ||
    collaboration.durability === 'unavailable' ||
    collaboration.durability === 'recovery_required' ||
    collaboration.durability === 'unauthorized';

  const deleteInfo = useMemo(() => {
    if (!deleteTarget) return null;
    if (deleteTarget.kind === 'file') return { files: 1, folders: 0 };
    const inside = descendantsOf(deleteTarget.path, api.files, api.folders);
    return { files: inside.files.length, folders: inside.folders.length };
  }, [deleteTarget, api.files, api.folders]);

  const closeBuffer = closeTarget ? api.getBuffer(closeTarget) : null;
  const deleteBuffer = deleteTarget?.kind === 'file' ? api.getBuffer(deleteTarget.id) : null;

  function openEntryDialog(dialog: EntryDialog) {
    if (dialog.mode === 'rename') {
      const name = dialog.target.path.split('/').pop() ?? '';
      setEntryName(name);
    } else {
      setEntryName('');
    }
    setEntryDialog(dialog);
  }

  async function handleEntrySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!entryDialog || entryBusy || !canEdit) return;
    setEntryFormError(null);

    const trimmed = entryName.trim();
    if (entryDialog.mode === 'rename') {
      const { target } = entryDialog;
      const nameError = validateEntryName(trimmed, target.kind);
      if (nameError) {
        setEntryFieldError(nameError);
        return;
      }
      const newPath = joinPath(parentPath(target.path), trimmed);
      if (newPath === target.path) {
        setEntryDialog(null);
        return;
      }
      const pathError = validateEntryPath(newPath, target.kind);
      if (pathError) {
        setEntryFieldError(pathError);
        return;
      }
      const conflict = pathConflict(newPath, api.files, api.folders, {
        fileId: target.kind === 'file' ? target.id : undefined,
        folderId: target.kind === 'folder' ? target.id : undefined,
      });
      if (conflict) {
        setEntryFieldError(`"${trimmed}" already exists in this folder.`);
        return;
      }
      if (target.kind === 'folder' && isSameOrInside(newPath, target.path)) {
        setEntryFieldError('A folder cannot be moved inside itself.');
        return;
      }
      setEntryBusy(true);
      const outcome =
        target.kind === 'file' ? await api.renameFile(target.id, newPath) : await api.renameFolder(target.id, newPath);
      setEntryBusy(false);
      if (!outcome.ok) {
        setEntryFormError(outcome.message);
        return;
      }
      setEntryDialog(null);
      return;
    }

    const kind = entryDialog.mode === 'new-file' ? 'file' : 'folder';
    const nameError = validateEntryName(trimmed, kind);
    if (nameError) {
      setEntryFieldError(nameError);
      return;
    }
    const path = joinPath(entryDialog.folder, trimmed);
    const pathError = validateEntryPath(path, kind);
    if (pathError) {
      setEntryFieldError(pathError);
      return;
    }
    if (pathConflict(path, api.files, api.folders)) {
      setEntryFieldError(`"${trimmed}" already exists in this folder.`);
      return;
    }
    const folderAncestor = api.files.find((file) => isSameOrInside(path, file.path) && path !== file.path);
    if (folderAncestor) {
      setEntryFieldError(`"${folderAncestor.path}" is a file, so it cannot hold anything inside it.`);
      return;
    }
    setEntryBusy(true);
    const outcome =
      entryDialog.mode === 'new-file' ? await api.createFile(path) : await api.createFolder(path);
    setEntryBusy(false);
    if (!outcome.ok) {
      setEntryFormError(outcome.message);
      return;
    }
    setEntryDialog(null);
  }

  async function handleDelete() {
    if (!deleteTarget || deleteBusy || !canEdit) return;
    setDeleteBusy(true);
    setDeleteError(null);
    const outcome =
      deleteTarget.kind === 'file' ? await api.deleteFile(deleteTarget.id) : await api.deleteFolder(deleteTarget.id);
    setDeleteBusy(false);
    if (!outcome.ok) {
      setDeleteError(outcome.message);
      return;
    }
    setDeleteTarget(null);
  }

  function requestCloseTab(fileId: string) {
    const buffer = api.getBuffer(fileId);
    if (buffer && hasUnsavedChanges(buffer)) {
      setCloseError(null);
      setCloseTarget(fileId);
      return;
    }
    api.closeTab(fileId);
  }

  async function saveAndClose() {
    if (!closeTarget || closeBusy) return;
    setCloseBusy(true);
    setCloseError(null);
    const buffer = api.getBuffer(closeTarget);
    if (!buffer) {
      setCloseBusy(false);
      setCloseTarget(null);
      return;
    }
    if (buffer.status === 'conflict') {
      setCloseError('Resolve the conflict first, or discard your changes.');
      setCloseBusy(false);
      return;
    }
    const saved = await api.saveFile(closeTarget);
    setCloseBusy(false);
    if (!saved) {
      const after = api.getBuffer(closeTarget);
      setCloseError(after?.error ?? 'The file could not be saved. Try again.');
      return;
    }
    api.closeTab(closeTarget);
    setCloseTarget(null);
  }

  async function handleReload() {
    if (!activeBuffer || actionBusy) return;
    setActionError(null);
    setActionBusy(true);
    const outcome = await api.reloadFromServer(activeBuffer.fileId);
    setActionBusy(false);
    if (!outcome.ok) setActionError(outcome.message);
  }

  async function handleOverwrite() {
    if (!activeBuffer || actionBusy) return;
    setActionError(null);
    setActionBusy(true);
    const outcome = await api.overwriteWithMine(activeBuffer.fileId);
    setActionBusy(false);
    if (!outcome.ok) setActionError(outcome.message);
  }

  async function handleSync() {
    if (syncing) return;
    setSyncing(true);
    setActionError(null);
    const outcome = await api.syncFromServer();
    setSyncing(false);
    if (!outcome.ok) setActionError(outcome.message);
  }

  async function handleCreateVersion() {
    if (!canEdit || versionBusy) return;
    const trimmedTitle = versionTitle.trim();
    if (!trimmedTitle) {
      setVersionError('A version title is required.');
      return;
    }
    const collaborationUrl = import.meta.env.VITE_COLLABORATION_URL?.trim();
    if (!collaborationUrl) {
      setVersionError('The collaboration server is not configured.');
      return;
    }
    const httpUrl = collaborationUrl.replace(/^wss?:\/\//i, 'http://').replace(/\/+$/, '');
    if (!supabase) {
      setVersionError('Supabase is not configured.');
      return;
    }
    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData.session?.access_token;
    if (!token) {
      setVersionError('Your session has ended. Sign in again.');
      return;
    }
    if (versionScope === 'file' && !activeBuffer) {
      setVersionError('Open a file before creating a file version.');
      return;
    }
    setVersionBusy(true);
    setVersionError(null);
    setVersionSuccess(null);
    try {
      const response = await fetch(`${httpUrl}/named-versions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          projectId: project.id,
          title: trimmedTitle,
          description: versionDescription.trim(),
          scope: versionScope,
          fileId: versionScope === 'file' ? activeBuffer?.fileId : null,
        }),
      });
      const data = (await response.json()) as { status?: string; versionId?: string; error?: string };
      if (!response.ok || data.status !== 'created' && data.status !== 'duplicate') {
        setVersionError(data.error ?? 'The version could not be created. Try again.');
        return;
      }
      setVersionSuccess(data.status === 'duplicate' ? 'That version already exists.' : 'Version created.');
      setVersionDialog(false);
      setVersionTitle('');
      setVersionDescription('');
    } catch {
      setVersionError('Could not reach the collaboration server. Try again.');
    } finally {
      setVersionBusy(false);
    }
  }

  function handleManualSave() {
    if (!activeBuffer || !canEdit || collabActive) return;
    if (activeBuffer.status === 'conflict') return;
    setActionError(null);
    void api.saveFile(activeBuffer.fileId);
  }

  const entryTitle =
    entryDialog?.mode === 'new-file'
      ? 'New file'
      : entryDialog?.mode === 'new-folder'
        ? 'New folder'
        : 'Rename';
  const entryKind: 'file' | 'folder' =
    entryDialog?.mode === 'new-folder'
      ? 'folder'
      : entryDialog?.mode === 'rename' && entryDialog.target.kind === 'folder'
        ? 'folder'
        : 'file';
  const entryFolder =
    entryDialog && entryDialog.mode !== 'rename'
      ? entryDialog.folder
      : entryDialog?.mode === 'rename'
        ? parentPath(entryDialog.target.path)
        : '';

  return (
    <div className={cn('ws__files', `ws__pane-${mobilePane}`)}>
      <div className="ws__mobile-pane" role="tablist" aria-label="Workspace view">
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === 'files'}
          className={cn('ws__mobile-pane-btn', mobilePane === 'files' && 'is-active')}
          onClick={() => setMobilePane('files')}
        >
          <FileText size={15} aria-hidden="true" />
          Files
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === 'code'}
          className={cn('ws__mobile-pane-btn', mobilePane === 'code' && 'is-active')}
          onClick={() => setMobilePane('code')}
        >
          <Code2 size={15} aria-hidden="true" />
          Code
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === 'tools'}
          className={cn('ws__mobile-pane-btn', mobilePane === 'tools' && 'is-active')}
          onClick={() => setMobilePane('tools')}
        >
          <Wrench size={15} aria-hidden="true" />
          Tools
        </button>
      </div>

      <div className="ws__tree">
        <FileTree
          tree={api.tree}
          activeFileId={api.activeId}
          canEdit={canEdit}
          onOpen={(fileId) => {
            api.openFile(fileId);
            setMobilePane('code');
          }}
          onNewFile={(folder) => openEntryDialog({ mode: 'new-file', folder })}
          onNewFolder={(folder) => openEntryDialog({ mode: 'new-folder', folder })}
          onRename={(target) => openEntryDialog({ mode: 'rename', target })}
          onDelete={(target) => {
            setDeleteError(null);
            setDeleteBusy(false);
            setDeleteTarget(target);
          }}
        />

        <dl className="ws__meta">
          <div>
            <dt>Owner</dt>
            <dd>{project.ownerId === user?.id ? `${project.ownerName} (you)` : project.ownerName}</dd>
          </div>
          <div>
            <dt>Team</dt>
            <dd>
              {project.teamName ? (
                <Link to={`/app/teams/${project.teamId}`} className="prj-card__link">
                  {project.teamName}
                </Link>
              ) : (
                'Personal project'
              )}
            </dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>{formatDate(project.createdAt)}</dd>
          </div>
          <div>
            <dt>Your access</dt>
            <dd>{roleLabels[project.role]}</dd>
          </div>
        </dl>
      </div>

      <div className="fx__main">
        {api.tabs.length > 0 ? (
          <>
            <div className="fx__tabbar" role="tablist" aria-label="Open files">
              {api.tabs.map((tab) => {
                const buffer = api.getBuffer(tab.id);
                const unsaved = buffer ? hasUnsavedChanges(buffer) : false;
                const active = api.activeId === tab.id;
                return (
                  <div key={tab.id} className={cn('fx__tab', active && 'is-active')}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className="fx__tab-name"
                      title={tab.path}
                      onClick={() => api.selectTab(tab.id)}
                    >
                      {unsaved && <span className="fx__dot" aria-label="Unsaved changes" />}
                      <span className="fx__tab-label mono">{tab.path.split('/').pop()}</span>
                    </button>
                    <button
                      type="button"
                      className="fx__tab-close"
                      aria-label={`Close ${tab.path}`}
                      onClick={() => requestCloseTab(tab.id)}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>

            {activeBuffer && (
              <>
                <div className="fx__toolbar">
                  <span className="fx__path mono" title={activeBuffer.path}>
                    {activeBuffer.path}
                  </span>
                  <span className="fx__toolbar-tags">
                    <CollaboratorsInFile
                      collaborators={collaboration.collaborators}
                      status={collaboration.status}
                    />
                    <Badge tone="outline">{activeBuffer.language}</Badge>
                    {showDurabilityBadge ? (
                      <Badge tone={durabilityTone}>{durabilityLabel}</Badge>
                    ) : (
                      <Badge tone={STATUS_TONES[activeBuffer.status]}>{statusLabel(activeBuffer)}</Badge>
                    )}
                    {canEdit && !collabActive && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={handleManualSave}
                        disabled={!activeHasUnsaved || activeBuffer.status === 'saving' || activeBuffer.status === 'conflict'}
                      >
                        Save
                      </Button>
                    )}
                    {canEdit && activeFile && (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteBusy(false);
                          setDeleteTarget({ kind: 'file', id: activeBuffer!.fileId, path: activeBuffer!.path });
                        }}
                      >
                        Delete
                      </Button>
                    )}
                  </span>
                </div>

                {!canEdit && (
                  <div className="fx__banner">
                    <Alert tone="info" title="Read-only access">
                      You are a viewer on this project. You can open files but you cannot edit, create or delete them.
                    </Alert>
                  </div>
                )}

                {tooLarge && canEdit && (
                  <div className="fx__banner">
                    <Alert tone="warn" title="Large file">
                      This file is larger than {MAX_EDITABLE_CHARS.toLocaleString()} characters. It opens read-only in this
                      editor so typing stays fast.
                    </Alert>
                  </div>
                )}

                {collaboration.status === 'unauthorized' && (
                  <div className="fx__banner">
                    <Alert tone="warn" title="Live collaboration access ended">
                      Your access to live collaboration for this file has ended. Reopen the file after access is restored.
                    </Alert>
                  </div>
                )}

                {(collaboration.status === 'recovery_required' ||
                  collaboration.durability === 'recovery_required') && (
                  <div className="fx__banner">
                    <Alert tone="danger" title="Recovery required">
                      The durable collaborative state for this file failed validation. Editing is blocked until a safe recovery is completed. The saved collaborative data has not been replaced with legacy file text.
                    </Alert>
                  </div>
                )}

                {(collaboration.status === 'persistence_unavailable' ||
                  (collabActive && collaboration.durability === 'unavailable')) && (
                  <div className="fx__banner">
                    <Alert tone="warn" title="Durable save is temporarily unavailable">
                      Your recent changes are not confirmed in durable storage yet. Keep this tab open while the server retries. Do not close the tab or leave until the status shows durably saved.
                    </Alert>
                  </div>
                )}

                {activeBuffer.status === 'error' && (
                  <div className="fx__banner">
                    <Alert tone="danger" title="The file was not saved">
                      {activeBuffer.error ?? 'The save failed. Your edits are still in this tab.'}
                    </Alert>
                    <div className="fx__banner-actions">
                      <Button size="sm" variant="secondary" iconLeft={<RotateCw size={13} aria-hidden="true" />} onClick={handleManualSave}>
                        Retry save
                      </Button>
                    </div>
                  </div>
                )}

                {activeBuffer.status === 'conflict' && activeBuffer.conflict && (
                  <div className="fx__banner">
                    <Alert tone="danger" title="This file changed on the server">
                      Someone saved a newer version (revision {activeBuffer.conflict.revision}
                      {activeBuffer.conflict.updatedAt ? `, ${formatTime(activeBuffer.conflict.updatedAt)}` : ''}). Your edits
                      are still in this tab. Reload the server version, or keep your version and save over it.
                    </Alert>
                    <div className="fx__banner-actions">
                      {canEdit && (
                        <Button size="sm" variant="secondary" loading={actionBusy} onClick={() => void handleOverwrite()}>
                          Keep my version
                        </Button>
                      )}
                      <Button size="sm" variant="secondary" loading={actionBusy} onClick={() => void handleReload()}>
                        Reload from server
                      </Button>
                    </div>
                  </div>
                )}

                {actionError && (
                  <div className="fx__banner">
                    <Alert tone="danger" title="That action could not be completed">
                      {actionError}
                    </Alert>
                  </div>
                )}

                {activeFile && (
                  <div className="fx__editor-body">
                    <CodeEditor
                      key={`${activeBuffer.fileId}:${activeBuffer.docEpoch}`}
                      value={activeBuffer.content}
                      language={activeBuffer.language}
                      readOnly={readOnlyEditor}
                      label={`Editor for ${activeBuffer.path}`}
                      collaboration={collaboration.binding}
                      onChange={(value) => {
                        if (collabActive) api.setCollaborativeContent(activeBuffer.fileId, value);
                        else if (canEdit) api.setContent(activeBuffer.fileId, value);
                        else api.setReadOnlyContent(activeBuffer.fileId, value);
                      }}
                      onSave={handleManualSave}
                    />
                  </div>
                )}

                <div className="fx__foot">
                  <span>
                    {!canEdit
                      ? 'Read-only'
                      : collabActive
                        ? collaboration.durability === 'durably_saved'
                          ? collaboration.durableSeq !== null
                            ? `Durably saved at version ${collaboration.durableSeq}`
                            : 'Durably saved'
                          : collaboration.durability === 'pending_sync'
                            ? 'Local changes are waiting to sync'
                            : collaboration.durability === 'awaiting_durable'
                              ? 'Awaiting durable save…'
                              : collaboration.durability === 'unavailable'
                                ? 'Not confirmed in durable storage'
                                : collaboration.durability === 'recovery_required'
                                  ? 'Recovery required — editing blocked'
                                  : 'Collaborative editing active'
                        : activeBuffer.status === 'saved'
                          ? activeBuffer.lastSavedAt
                            ? `Saved at ${formatTime(activeBuffer.lastSavedAt)}`
                            : 'Saved'
                          : activeBuffer.status === 'saving'
                            ? 'Saving to the server…'
                            : activeBuffer.status === 'error'
                              ? 'Not saved'
                              : activeBuffer.status === 'conflict'
                                ? 'Not saved'
                                : 'Autosave runs shortly after you stop typing'}
                  </span>
                  <span className="ws__statusbar-spacer" />
                  <span>{canEdit ? 'Ctrl+S or Cmd+S saves now' : 'Viewer access'}</span>
                </div>
              </>
            )}
          </>
        ) : (
          <div className="fx__empty">
            <EmptyState
              compact
              icon={<FileText size={18} />}
              title={api.files.length === 0 ? 'Your workspace is ready.' : 'No file open'}
              description={
                canEdit
                  ? api.files.length === 0
                    ? 'Create the first file to start writing code. It is saved to the project for every member.'
                    : 'Pick a file in the tree to open it, or create a new one.'
                  : api.files.length === 0
                    ? 'This project has no files yet. Only project editors can add files.'
                    : 'Pick a file in the tree to view it.'
              }
              action={
                canEdit ? (
                  <Button size="sm" iconLeft={<Plus size={15} aria-hidden="true" />} onClick={() => openEntryDialog({ mode: 'new-file', folder: '' })}>
                    New file
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}
      </div>

      <aside className="ws__side" aria-label="Workspace tools and team">
        <div className="ws__side-block">
          <h2 className="ws__side-title">Tools</h2>
          <ul className="ws__tools">
            <li>
              <PencilLine size={15} aria-hidden="true" />
              <span>File editor</span>
              <Badge tone="accent">Active</Badge>
            </li>
            {plannedTools.map((tool) => (
              <li key={tool.label}>
                <tool.icon size={15} aria-hidden="true" />
                <span>{tool.label}</span>
                <Badge tone="outline">Planned</Badge>
              </li>
            ))}
          </ul>
          <p className="ws__side-note">
            The file editor and project tasks are active in this build. Every other tool is listed so you can see where
            it will live.
          </p>
          <Button
            variant="ghost"
            size="sm"
            iconLeft={<RotateCw size={13} aria-hidden="true" />}
            loading={syncing}
            onClick={() => void handleSync()}
          >
            Reload project files
          </Button>
          {canEdit && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setVersionError(null);
                setVersionSuccess(null);
                setVersionDialog(true);
              }}
            >
              Create version
            </Button>
          )}
          {versionSuccess && (
            <p className="ws__side-note">{versionSuccess}</p>
          )}
        </div>

        <div className="ws__side-block">
          <h2 className="ws__side-title">Collaborators</h2>
          <ul className="ws__members">
            {project.members.map((member) => (
              <li key={member.userId}>
                <Avatar name={member.name} size="sm" />
                <span className="ws__member-name">
                  {member.name}
                  {member.userId === user?.id ? ' (you)' : ''}
                </span>
                <Badge tone="outline">{roleLabels[member.role]}</Badge>
              </li>
            ))}
          </ul>
          <div className="ws__collab">
            <span className="ws__collab-icon" aria-hidden="true">
              <Users size={16} />
            </span>
            <div>
              <p className="ws__collab-title">
                {project.members.length > 1 ? 'Project members can see each other' : 'Just you for now'}
              </p>
              <p className="ws__collab-text">
                People join this project only by accepting an invitation. The database checks every invitation.
              </p>
            </div>
          </div>
        </div>
      </aside>

      <Modal
        open={entryDialog !== null}
        onClose={() => (entryBusy ? undefined : setEntryDialog(null))}
        title={entryTitle}
        description={
          entryDialog?.mode === 'new-file'
            ? 'Create a file in this project. Use a name with an extension, for example app.tsx.'
            : entryDialog?.mode === 'new-folder'
              ? 'Create a folder. Files inside it use the folder name in their path.'
              : 'Enter a new name. The file or folder stays in the same place.'
        }
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEntryDialog(null)} disabled={entryBusy}>
              Cancel
            </Button>
            <Button type="submit" form="fx-entry-form" loading={entryBusy}>
              {entryDialog?.mode === 'rename' ? 'Rename' : entryDialog?.mode === 'new-folder' ? 'Create folder' : 'Create file'}
            </Button>
          </>
        }
      >
        <form id="fx-entry-form" className="prj-form" onSubmit={handleEntrySubmit} noValidate>
          {entryFormError && (
            <Alert tone="danger" title="That name could not be used">
              {entryFormError}
            </Alert>
          )}
          {entryFolder && (
            <p className="fx__dialog-path">
              In folder <span className="mono">{entryFolder}</span>
            </p>
          )}
          <Input
            label={entryKind === 'folder' ? 'Folder name' : 'File name'}
            value={entryName}
            autoFocus
            maxLength={64}
            spellCheck={false}
            autoCapitalize="off"
            placeholder={entryKind === 'folder' ? 'for example src' : 'for example src/app.tsx'}
            onChange={(event) => {
              setEntryName(event.target.value);
              if (entryFieldError) setEntryFieldError(null);
            }}
            error={entryFieldError ?? undefined}
            hint={
              entryDialog?.mode === 'rename'
                ? 'No / and no spaces.'
                : entryDialog?.folder
                  ? 'No / and no spaces.'
                  : 'Use / to put the file in a folder, for example src/app.tsx.'
            }
          />
        </form>
      </Modal>

      <Modal
        open={deleteTarget !== null}
        onClose={() => (deleteBusy ? undefined : setDeleteTarget(null))}
        title={deleteTarget?.kind === 'folder' ? 'Delete folder' : 'Delete file'}
        description="This removes the entry from the project for every member. It cannot be undone."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>
              Cancel
            </Button>
            <Button variant="danger" loading={deleteBusy} onClick={() => void handleDelete()}>
              Delete
            </Button>
          </>
        }
      >
        {deleteTarget && (
          <div className="prj-form">
            {deleteError && (
              <Alert tone="danger" title="Could not delete">
                {deleteError}
              </Alert>
            )}
            <Alert tone="danger" title={`Delete ${deleteTarget.path}?`}>
              {deleteTarget.kind === 'folder'
                ? deleteInfo && deleteInfo.files > 0
                  ? `This also deletes ${deleteInfo.files} ${deleteInfo.files === 1 ? 'file' : 'files'} inside the folder.`
                  : 'The folder is empty.'
                : 'The file is removed from the project.'}
              {deleteBuffer && hasUnsavedChanges(deleteBuffer)
                ? ' This file has unsaved changes in an open tab; they will be lost.'
                : deleteTarget?.kind === 'folder' && api.files.some((file) =>
                      isSameOrInside(file.path, deleteTarget.path) &&
                      api.getBuffer(file.id) !== null &&
                      hasUnsavedChanges(api.getBuffer(file.id)!),
                    )
                  ? ' One or more files in this folder have unsaved changes in open tabs; they will be lost.'
                  : ''}
            </Alert>
          </div>
        )}
      </Modal>

      <Modal
        open={closeTarget !== null}
        onClose={() => (closeBusy ? undefined : setCloseTarget(null))}
        title="Save changes before closing?"
        description={closeBuffer ? closeBuffer.path : ''}
        size="sm"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                if (!closeTarget) return;
                api.closeTab(closeTarget);
                setCloseTarget(null);
              }}
              disabled={closeBusy}
            >
              Discard changes
            </Button>
            <span style={{ flex: 1 }} />
            <Button variant="secondary" onClick={() => setCloseTarget(null)} disabled={closeBusy}>
              Cancel
            </Button>
            <Button loading={closeBusy} onClick={() => void saveAndClose()}>
              Save and close
            </Button>
          </>
        }
      >
        <div className="prj-form">
          {closeError && (
            <Alert tone="danger" title="Could not save">
              {closeError}
            </Alert>
          )}
          <p>This file has unsaved changes. Save them before you close the tab, or discard them.</p>
        </div>
      </Modal>

      <Modal
        open={versionDialog}
        onClose={() => (versionBusy ? undefined : setVersionDialog(false))}
        title="Create version"
        description="Save the current project state as a named milestone."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setVersionDialog(false)} disabled={versionBusy}>
              Cancel
            </Button>
            <Button loading={versionBusy} onClick={() => void handleCreateVersion()}>
              Create
            </Button>
          </>
        }
      >
        <div className="prj-form">
          {versionError && (
            <Alert tone="danger" title="Could not create version">
              {versionError}
            </Alert>
          )}
          <Input
            label="Title"
            value={versionTitle}
            autoFocus
            maxLength={120}
            onChange={(event) => setVersionTitle(event.target.value)}
          />
          <Input
            label="Description"
            value={versionDescription}
            onChange={(event) => setVersionDescription(event.target.value)}
          />
          <label className="prj-form__field">
            <span>Scope</span>
            <select
              value={versionScope}
              onChange={(event) => setVersionScope(event.target.value as 'project' | 'file')}
            >
              <option value="project">Entire project</option>
              <option value="file">Current file</option>
            </select>
          </label>
        </div>
      </Modal>

      <Modal
        open={api.leavePrompt !== null}
        onClose={() => (api.leaving ? undefined : api.cancelLeave())}
        title="You have unsaved changes"
        description="Some open files are not saved to the server yet."
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={api.leaveWithoutSaving} disabled={api.leaving}>
              Leave without saving
            </Button>
            <span style={{ flex: 1 }} />
            <Button variant="secondary" onClick={api.cancelLeave} disabled={api.leaving}>
              Stay
            </Button>
            <Button loading={api.leaving} onClick={() => void api.saveAndLeave()}>
              Save and leave
            </Button>
          </>
        }
      >
        <div className="prj-form">
          {api.leaveError && (
            <Alert tone="danger" title="Could not leave">
              {api.leaveError}
            </Alert>
          )}
          <p>
            Save your changes before you leave this project. If a file has a conflict, stay and resolve it first.
          </p>
        </div>
      </Modal>
    </div>
  );
}
