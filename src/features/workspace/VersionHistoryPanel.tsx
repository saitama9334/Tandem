import { History, PencilLine, RefreshCw, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Project } from '@/types/models';
import { Badge, Button, EmptyState, ErrorState, Input, Modal, Skeleton, Textarea } from '@/components/ui';
import { useVersionHistory } from './useVersionHistory';
import { versionService } from '@/services';
import { invalidateCollaborativeDocuments } from './collaboration/config';
import { supabase } from '@/lib/supabase';
import { VersionDiffView } from './VersionDiffView';
import { formatDate, formatRelativeDate } from '@/lib/format';
import { groupVersionsByDate } from './versionHistory';
import './versionHistory.css';

interface VersionHistoryPanelProps {
  project: Project;
  canEdit: boolean;
}

export function versionTitle(version: { versionType: string; title: string | null }): string {
  if (version.versionType === 'named') return version.title ?? 'Named version';
  return 'Automatic checkpoint';
}

export function VersionHistoryPanel({ project, canEdit }: VersionHistoryPanelProps) {
  const history = useVersionHistory(project.id);
  const [renameOpen, setRenameOpen] = useState(false);
  const [mode, setMode] = useState<'browse' | 'compare'>('browse');
  const [projectRestoreOpen, setProjectRestoreOpen] = useState(false);
  const [projectRestoring, setProjectRestoring] = useState(false);
  const [projectRestoreError, setProjectRestoreError] = useState<string | null>(null);
  const [projectRestoreSuccess, setProjectRestoreSuccess] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [renameDescription, setRenameDescription] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);

  useEffect(() => {
    if (!history.detail) return;
    setRenameTitle(history.detail.title ?? '');
    setRenameDescription(history.detail.description ?? '');
    setRenameError(null);
  }, [history.detail?.id]);

  const groups = groupVersionsByDate(history.versions);

  async function handleProjectRestore() {
    if (!history.detail) return;
    setProjectRestoring(true);
    setProjectRestoreError(null);
    const expectedUpdatedAt = null;
    const result = await versionService.restoreProject(history.detail.id, expectedUpdatedAt);
    setProjectRestoring(false);
    if (!result.ok) {
      setProjectRestoreError(result.error.message);
      return;
    }
    let invalidationNote = '';
    if (history.detail?.projectId) {
      const inv = await invalidateCollaborativeDocuments(history.detail.projectId, null, async () => {
        const { data } = await (supabase as any).auth.getSession();
        return data?.session?.access_token ?? null;
      });
      if (inv.attempted && !inv.ok) {
        invalidationNote = ' Live document invalidation could not be confirmed; collaborators should reopen files.';
      }
    }
    setProjectRestoreSuccess(
      `Project restored. ${result.data.restored} files updated, ${result.data.added} added, ${result.data.deleted} removed.${invalidationNote}`,
    );
    setProjectRestoreOpen(false);
  }

  async function handleRename() {
    if (!history.detail || !canEdit || history.detail.versionType !== 'named') return;
    const trimmed = renameTitle.trim();
    if (!trimmed) {
      setRenameError('A version title is required.');
      return;
    }
    setRenameError(null);
    const saved = await history.updateMetadata(trimmed, renameDescription.trim());
    if (saved) setRenameOpen(false);
  }

  if (history.status === 'loading' && history.versions.length === 0) {
    return (
      <div className="version-history" aria-busy="true">
        <Skeleton height={40} radius={10} />
        <div style={{ height: 8 }} />
        <Skeleton height={64} radius={10} />
        <div style={{ height: 8 }} />
        <Skeleton height={64} radius={10} />
      </div>
    );
  }

  if (history.status === 'error' && history.versions.length === 0) {
    return (
      <ErrorState
        title="Version history could not be loaded"
        message={history.error ?? 'Try again in a moment.'}
        onRetry={() => void history.reload()}
      />
    );
  }

  return (
    <div className="version-history">
      <div className="version-history__head">
        <h2 className="version-history__title">{mode === 'browse' ? 'Version history' : 'Compare versions'}</h2>
        <div className="version-history__head-actions">
          <div className="version-history__filters" role="group" aria-label="History mode">
            <button
              type="button"
              className={`version-history__filter${mode === 'browse' ? ' is-active' : ''}`}
              onClick={() => setMode('browse')}
            >
              Browse
            </button>
            <button
              type="button"
              className={`version-history__filter${mode === 'compare' ? ' is-active' : ''}`}
              onClick={() => setMode('compare')}
            >
              Compare
            </button>
          </div>
          {mode === 'browse' && (
            <div className="version-history__filters" role="group" aria-label="Version filters">
            <button
              type="button"
              className={`version-history__filter${history.filter === 'all' ? ' is-active' : ''}`}
              onClick={() => history.setFilter('all')}
            >
              All
            </button>
            <button
              type="button"
              className={`version-history__filter${history.filter === 'named' ? ' is-active' : ''}`}
              onClick={() => history.setFilter('named')}
            >
              Named
            </button>
            <button
              type="button"
              className={`version-history__filter${history.filter === 'checkpoint' ? ' is-active' : ''}`}
              onClick={() => history.setFilter('checkpoint')}
            >
              Checkpoints
            </button>
          </div>
          )}
          {mode === 'browse' && (
            <Button
              size="sm"
              variant="ghost"
              iconLeft={<RefreshCw size={13} aria-hidden="true" />}
              onClick={() => void history.reload()}
            >
              Refresh
            </Button>
          )}
        </div>
      </div>

      {mode === 'compare' ? (
        <VersionDiffView versions={history.versions} canEdit={canEdit} onBack={() => setMode('browse')} />
      ) : history.versions.length === 0 ? (
        <EmptyState
          compact
          icon={<History size={18} />}
          title="Your project history starts here."
          description="Automatic checkpoints and named versions will appear here as the project changes."
        />
      ) : (
        <>
          <div className="version-history__layout">
            <div className="version-history__timeline">
              {groups.map((group) => (
                <section key={group.label} className="version-history__group" aria-label={group.label}>
                  <h3 className="version-history__group-label">{group.label}</h3>
                  <ul className="version-history__list">
                    {group.items.map((version) => {
                      const active = history.selectedId === version.id;
                      const named = version.versionType === 'named';
                      return (
                        <li key={version.id}>
                          <button
                            type="button"
                            className={`version-history__item${active ? ' is-active' : ''}${named ? ' is-named' : ''}`}
                            onClick={() => void history.select(version.id)}
                            aria-pressed={active}
                          >
                            <div className="version-history__item-head">
                              <Badge tone={named ? 'accent' : 'neutral'}>{named ? 'Named' : 'Checkpoint'}</Badge>
                              <span className="version-history__item-title">{versionTitle(version)}</span>
                            </div>
                            {version.description && (
                              <p className="version-history__item-desc">{version.description}</p>
                            )}
                            <div className="version-history__item-meta">
                              <span>{version.createdByName}</span>
                              <span aria-hidden="true">·</span>
                              <time dateTime={version.createdAt}>{formatRelativeDate(version.createdAt)}</time>
                              <span aria-hidden="true">·</span>
                              <span>{version.fileCount} files</span>
                              {version.scope === 'file' && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>File scope</span>
                                </>
                              )}
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}

              {history.hasMore && (
                <div className="version-history__more">
                  <Button size="sm" variant="secondary" loading={history.loadingMore} onClick={() => void history.loadMore()}>
                    Load more
                  </Button>
                </div>
              )}
            </div>

            <aside className="version-history__details" aria-label="Version details">
              {!history.selectedId && (
                <div className="version-history__details-empty">
                  <p>Select a version to inspect its details.</p>
                </div>
              )}

              {history.detailStatus === 'loading' && (
                <div aria-busy="true">
                  <Skeleton height={24} radius={8} />
                  <div style={{ height: 8 }} />
                  <Skeleton height={16} radius={6} />
                  <div style={{ height: 8 }} />
                  <Skeleton height={80} radius={8} />
                </div>
              )}

              {history.detailStatus === 'error' && (
                <ErrorState
                  title="Version details could not be loaded"
                  message={history.detailError ?? 'Try again in a moment.'}
                  onRetry={() => (history.selectedId ? void history.select(history.selectedId) : undefined)}
                />
              )}

              {history.detailStatus === 'ready' && history.detail && (
                <div className="version-history__detail">
                  <div className="version-history__detail-head">
                    <div>
                      <Badge tone={history.detail.versionType === 'named' ? 'accent' : 'neutral'}>
                        {history.detail.versionType === 'named' ? 'Named version' : 'Automatic checkpoint'}
                      </Badge>
                      <h3 className="version-history__detail-title">{versionTitle(history.detail)}</h3>
                    </div>
                    {canEdit && history.detail.versionType === 'named' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        iconLeft={<PencilLine size={13} aria-hidden="true" />}
                        onClick={() => setRenameOpen(true)}
                      >
                        Edit
                      </Button>
                    )}
                    {canEdit && (
                      <Button
                        size="sm"
                        variant="secondary"
                        iconLeft={<RotateCcw size={13} aria-hidden="true" />}
                        onClick={() => { setProjectRestoreError(null); setProjectRestoreSuccess(null); setProjectRestoreOpen(true); }}
                      >
                        Restore project
                      </Button>
                    )}
                  </div>

                  {history.detail.description && (
                    <p className="version-history__detail-desc">{history.detail.description}</p>
                  )}

                  <dl className="version-history__detail-meta">
                    <div>
                      <dt>Created by</dt>
                      <dd>{history.detail.createdByName}</dd>
                    </div>
                    <div>
                      <dt>Created</dt>
                      <dd>{formatDate(history.detail.createdAt)}</dd>
                    </div>
                    <div>
                      <dt>Scope</dt>
                      <dd>{history.detail.scope === 'file' ? 'File' : 'Project'}</dd>
                    </div>
                    <div>
                      <dt>Files</dt>
                      <dd>{history.detail.fileCount}</dd>
                    </div>
                  </dl>

                  {history.updateError && (
                    <div className="version-history__banner">
                      <span>{history.updateError}</span>
                    </div>
                  )}

                  {projectRestoreSuccess && (
                    <div className="version-history__banner" style={{ background: 'var(--success-soft, rgba(34,197,94,0.12))', color: 'var(--ink-2)' }}>
                      <span>{projectRestoreSuccess}</span>
                    </div>
                  )}

                  <div className="version-history__files">
                    <h4 className="version-history__files-title">Included files</h4>
                    {history.detail.files.length === 0 ? (
                      <p className="version-history__files-empty">No file metadata was stored for this version.</p>
                    ) : (
                      <ul className="version-history__file-list">
                        {history.detail.files.map((file) => (
                          <li key={file.id} className="version-history__file">
                            <div className="version-history__file-head">
                              <span className="version-history__file-path mono">{file.path}</span>
                              <Badge tone="outline">{file.language}</Badge>
                            </div>
                            <div className="version-history__file-meta">
                              <span>{file.byteSize} bytes</span>
                              <span aria-hidden="true">·</span>
                              <span>{file.isCollaborative ? 'Collaborative' : 'Standard'}</span>
                              <span aria-hidden="true">·</span>
                              <span className="mono">{file.contentSha256.slice(0, 12)}</span>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </aside>
          </div>
        </>
      )}

      <Modal
        open={renameOpen}
        onClose={() => (history.updating ? undefined : setRenameOpen(false))}
        title="Edit version"
        description="Rename this named version or update its description."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setRenameOpen(false)} disabled={history.updating}>
              Cancel
            </Button>
            <Button loading={history.updating} onClick={() => void handleRename()}>
              Save
            </Button>
          </>
        }
      >
        <div className="prj-form">
          {renameError && (
            <div className="version-history__banner">
              <span>{renameError}</span>
            </div>
          )}
          <Input
            label="Title"
            value={renameTitle}
            autoFocus
            maxLength={120}
            onChange={(event) => setRenameTitle(event.target.value)}
          />
          <Textarea
            label="Description"
            rows={3}
            value={renameDescription}
            onChange={(event) => setRenameDescription(event.target.value)}
          />
        </div>
      </Modal>

      <Modal
        open={projectRestoreOpen}
        onClose={() => (projectRestoring ? undefined : setProjectRestoreOpen(false))}
        title="Restore entire project"
        description="Replace all project files with the selected historical version."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setProjectRestoreOpen(false)} disabled={projectRestoring}>
              Cancel
            </Button>
            <Button loading={projectRestoring} onClick={() => void handleProjectRestore()}>
              Restore Project
            </Button>
          </>
        }
      >
        <div className="prj-form">
          {projectRestoreError && (
            <div className="version-history__banner">
              <span>{projectRestoreError}</span>
            </div>
          )}
          {history.detail && (
            <>
              <p className="version-history__detail-desc">
                Source version: {versionTitle(history.detail)}
              </p>
              <p className="version-history__detail-desc">
                Files in snapshot: {history.detail.fileCount}
              </p>
            </>
          )}
          <p className="version-history__detail-desc">
            A safety checkpoint of the current project state will be created first. Files not present in the snapshot will be removed. This cannot be undone except by restoring again.
          </p>
        </div>
      </Modal>
    </div>
  );
}
