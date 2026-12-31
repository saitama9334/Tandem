import { useEffect, useState } from 'react';
import type { ContributionComment, ContributionDetail, ContributionReview, ContributionSummary, Project, ProjectVersionDetail, ProjectVersionFile } from '@/types/models';
import { Badge, Button, EmptyState, ErrorState, Input, Modal, Skeleton, Textarea } from '@/components/ui';
import { contributionService, versionService } from '@/services';
import { invalidateCollaborativeDocuments } from './collaboration/config';
import { supabase } from '@/lib/supabase';
import { classifyFileChanges, type FileChange } from './versionDiff';
import { diffLines, type DiffLine } from '@/lib/diff';
import { formatDate, formatRelativeDate } from '@/lib/format';

interface ContributionsPanelProps {
  project: Project;
  canEdit: boolean;
  currentUserId: string | null;
}

const STATUS_TONE: Record<string, 'neutral' | 'accent' | 'warn' | 'danger' | 'info'> = {
  draft: 'neutral',
  open: 'info',
  changes_requested: 'warn',
  approved: 'accent',
  accepted: 'accent',
  closed: 'danger',
};

export function ContributionsPanel({ project, canEdit, currentUserId }: ContributionsPanelProps) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [contributions, setContributions] = useState<ContributionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ContributionDetail | null>(null);
  const [detailStatus, setDetailStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [comments, setComments] = useState<ContributionComment[]>([]);
  const [reviews, setReviews] = useState<ContributionReview[]>([]);
  const [baseDetail, setBaseDetail] = useState<ProjectVersionDetail | null>(null);
  const [changes, setChanges] = useState<FileChange[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffLinesState, setDiffLinesState] = useState<DiffLine[] | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState('');
  const [createDescription, setCreateDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  const [commentBody, setCommentBody] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [commentSubmitting, setCommentSubmitting] = useState(false);

  async function loadList() {
    setStatus('loading');
    setError(null);
    const result = await contributionService.list(project.id);
    if (result.ok) {
      setContributions(result.data);
      setStatus('ready');
    } else {
      setError(result.error.message);
      setStatus('error');
    }
  }

  useEffect(() => {
    void loadList();
  }, [project.id]);

  async function openContribution(id: string) {
    setSelectedId(id);
    setDetail(null);
    setDetailStatus('loading');
    setComments([]);
    setReviews([]);
    setBaseDetail(null);
    setChanges([]);
    setSelectedPath(null);
    setDiffLinesState(null);
    setActionError(null);

    const result = await contributionService.get(id);
    if (!result.ok) {
      setDetailStatus('error');
      return;
    }
    setDetail(result.data);
    setDetailStatus('ready');

    // load base version
    if (result.data.baseVersionId) {
      const baseResult = await versionService.get(result.data.baseVersionId);
      if (baseResult.ok) setBaseDetail(baseResult.data);
    }

    // comments and reviews
    const [cr, rv] = await Promise.all([
      contributionService.listComments(id),
      contributionService.listReviews(id),
    ]);
    if (cr.ok) setComments(cr.data);
    if (rv.ok) setReviews(rv.data);
  }

  useEffect(() => {
    if (!detail || !baseDetail) {
      if (detail && !detail.baseVersionId) {
        // no base: all files added
        const proposed = detail.files.map((f) => ({
          id: f.id,
          versionId: '',
          fileId: f.baseFileId,
          path: f.path,
          language: f.language,
          contentSha256: f.contentSha256,
          byteSize: f.content.length,
          isCollaborative: f.isCollaborative,
          collaborativeSnapshotId: null,
          createdAt: f.createdAt,
        })) as ProjectVersionFile[];
        setChanges(classifyFileChanges([], proposed));
      }
      return;
    }
    const proposed = detail.files.map((f) => ({
      id: f.id,
      versionId: '',
      fileId: f.baseFileId,
      path: f.path,
      language: f.language,
      contentSha256: f.contentSha256,
      byteSize: f.content.length,
      isCollaborative: f.isCollaborative,
      collaborativeSnapshotId: null,
      createdAt: f.createdAt,
    })) as ProjectVersionFile[];
    setChanges(classifyFileChanges(baseDetail.files, proposed));
  }, [detail, baseDetail]);

  async function selectFile(change: FileChange) {
    setSelectedPath(change.path);
    setDiffLoading(true);
    setDiffLinesState(null);
    if (!detail) {
      setDiffLoading(false);
      return;
    }
    const proposedFile = detail.files.find((f) => f.path === change.path);
    let proposedContent = proposedFile?.content ?? '';
    let baseContent = '';
    if (detail.baseVersionId && change.status !== 'added') {
      const result = await versionService.getFileContent(detail.baseVersionId, change.oldPath ?? change.path);
      if (result.ok && result.data) baseContent = result.data.content;
    }
    if (change.status === 'deleted') {
      // base content only; proposed empty
      proposedContent = '';
      if (detail.baseVersionId) {
        const result = await versionService.getFileContent(detail.baseVersionId, change.path);
        if (result.ok && result.data) baseContent = result.data.content;
      }
    }
    setDiffLinesState(diffLines(baseContent, proposedContent));
    setDiffLoading(false);
  }

  async function handleCreate() {
    setCreating(true);
    setCreateError(null);
    const latest = await versionService.list(project.id, { limit: 1 });
    const baseVersionId = latest.ok && latest.data.versions.length > 0 ? latest.data.versions[0].id : null;
    const payload = project.files.map((f) => ({
      path: f.path,
      language: f.language,
      content: f.content,
      baseFileId: f.id,
      baseRevision: f.revision,
      isCollaborative: false,
    }));
    const result = await contributionService.create(project.id, createTitle, createDescription, baseVersionId, payload);
    setCreating(false);
    if (!result.ok) {
      setCreateError(result.error.message);
      return;
    }
    setCreateOpen(false);
    setCreateTitle('');
    setCreateDescription('');
    await loadList();
    await openContribution(result.data.id);
  }

  async function runAction(fn: () => Promise<{ ok: boolean; error?: { message: string } }>) {
    setActionLoading(true);
    setActionError(null);
    const result = await fn();
    setActionLoading(false);
    if (!result.ok) {
      setActionError((result as { error?: { message: string } }).error?.message ?? 'Action failed.');
      return false;
    }
    return true;
  }

  const isAuthor = detail?.authorId === currentUserId;
  const canReview = canEdit && !isAuthor;
  const canAccept = (project.role === 'owner' || project.role === 'admin') && detail?.status === 'approved';
  const canClose = canEdit && detail?.status !== 'accepted' && (isAuthor || project.role === 'owner' || project.role === 'admin');

  // loading states
  if (status === 'loading' && contributions.length === 0) {
    return (
      <div aria-busy="true">
        <Skeleton height={40} radius={10} />
        <div style={{ height: 8 }} />
        <Skeleton height={64} radius={10} />
      </div>
    );
  }
  if (status === 'error' && contributions.length === 0) {
    return <ErrorState title="Contributions could not be loaded" message={error ?? 'Try again.'} onRetry={() => void loadList()} />;
  }

  // Detail view
  if (selectedId) {
    if (detailStatus === 'loading' || !detail) {
      return (
        <div aria-busy="true">
          <Skeleton height={24} radius={8} />
          <div style={{ height: 8 }} />
          <Skeleton height={120} radius={8} />
        </div>
      );
    }
    if (detailStatus === 'error') {
      return <ErrorState title="Contribution could not be loaded" message="Try again." onRetry={() => void openContribution(selectedId)} />;
    }

    return (
      <div className="version-history">
        <div className="version-history__head">
          <h2 className="version-history__title">Contribution</h2>
          <div className="version-history__head-actions">
            <Button size="sm" variant="secondary" onClick={() => { setSelectedId(null); setDetail(null); }}>
              Back to list
            </Button>
          </div>
        </div>

        <div className="version-history__detail">
          <div className="version-history__detail-head">
            <div>
              <Badge tone={STATUS_TONE[detail.status] ?? 'neutral'}>{detail.status.replace('_', ' ')}</Badge>
              <h3 className="version-history__detail-title">{detail.title}</h3>
            </div>
          </div>
          {detail.description && <p className="version-history__detail-desc">{detail.description}</p>}

          <dl className="version-history__detail-meta">
            <div><dt>Author</dt><dd>{detail.authorName}</dd></div>
            <div><dt>Created</dt><dd>{formatDate(detail.createdAt)}</dd></div>
            <div><dt>Files</dt><dd>{detail.fileCount}</dd></div>
            {detail.submittedAt && <div><dt>Submitted</dt><dd>{formatDate(detail.submittedAt)}</dd></div>}
            {detail.reviewedAt && <div><dt>Reviewed</dt><dd>{formatDate(detail.reviewedAt)}</dd></div>}
          </dl>

          {actionError && (
            <div className="version-history__banner"><span>{actionError}</span></div>
          )}

          <div className="version-history__files">
            <h4 className="version-history__files-title">Changed files</h4>
            {changes.length === 0 ? (
              <p className="version-history__files-empty">No file changes.</p>
            ) : (
              <ul className="version-history__file-list">
                {changes.map((change) => (
                  <li key={change.path}>
                    <button
                      type="button"
                      className={`version-history__file${selectedPath === change.path ? ' is-active' : ''}`}
                      onClick={() => void selectFile(change)}
                    >
                      <div className="version-history__file-head">
                        <span className="version-history__file-path mono">{change.path}</span>
                        <Badge tone="neutral">{change.status}</Badge>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {selectedPath && (
            <div className="version-diff__viewer">
              <div className="version-diff__file-head">
                <span className="version-history__file-path mono">{selectedPath}</span>
              </div>
              {diffLoading ? (
                <Skeleton height={120} radius={8} />
              ) : diffLinesState === null ? (
                <p className="version-history__files-empty">Could not load diff.</p>
              ) : diffLinesState.length === 0 ? (
                <p className="version-history__files-empty">No differences.</p>
              ) : (
                <pre className="version-diff__code">
                  <code>
                    {diffLinesState.map((line, index) => {
                      const cls =
                        line.op === 'added'
                          ? 'version-diff__line version-diff__line--added'
                          : line.op === 'removed'
                            ? 'version-diff__line version-diff__line--removed'
                            : 'version-diff__line';
                      const marker = line.op === 'added' ? '+' : line.op === 'removed' ? '-' : ' ';
                      return (
                        <div key={index} className={cls}>
                          <span className="version-diff__lineno">{line.oldLineNo ?? ''}</span>
                          <span className="version-diff__lineno">{line.newLineNo ?? ''}</span>
                          <span className="version-diff__marker" aria-hidden="true">{marker}</span>
                          <span className="version-diff__content">{line.content === '' ? ' ' : line.content}</span>
                        </div>
                      );
                    })}
                  </code>
                </pre>
              )}
            </div>
          )}

          <div className="version-history__files">
            <h4 className="version-history__files-title">Reviews</h4>
            {reviews.length === 0 ? (
              <p className="version-history__files-empty">No reviews yet.</p>
            ) : (
              <ul className="version-history__file-list">
                {reviews.map((r) => (
                  <li key={r.id} className="version-history__file">
                    <div className="version-history__file-head">
                      <span className="version-history__file-path">{r.reviewerName}</span>
                      <Badge tone={r.decision === 'approved' ? 'accent' : 'warn'}>{r.decision.replace('_', ' ')}</Badge>
                    </div>
                    {r.body && <p className="version-history__files-empty">{r.body}</p>}
                    <div className="version-history__file-meta">
                      <time dateTime={r.createdAt}>{formatRelativeDate(r.createdAt)}</time>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {canReview && (detail.status === 'open' || detail.status === 'changes_requested' || detail.status === 'approved') && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button
                size="sm"
                loading={actionLoading}
                onClick={() =>
                  runAction(async () => {
                    const r = await contributionService.review(detail.id, 'approved', '');
                    if (r.ok) await openContribution(detail.id);
                    return r;
                  })
                }
              >
                Approve
              </Button>
              <Button
                size="sm"
                variant="secondary"
                loading={actionLoading}
                onClick={() => {
                  const body = window.prompt('What changes are needed?') ?? '';
                  void runAction(async () => {
                    const r = await contributionService.review(detail.id, 'changes_requested', body);
                    if (r.ok) await openContribution(detail.id);
                    return r;
                  });
                }}
              >
                Request changes
              </Button>
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            {isAuthor && (detail.status === 'draft' || detail.status === 'changes_requested') && (
              <Button
                size="sm"
                loading={actionLoading}
                onClick={() =>
                  runAction(async () => {
                    const r = await contributionService.submit(detail.id);
                    if (r.ok) await openContribution(detail.id);
                    return r;
                  })
                }
              >
                Submit for review
              </Button>
            )}
            {canAccept && (
              <Button
                size="sm"
                loading={actionLoading}
                onClick={() =>
                  runAction(async () => {
                    const r = await contributionService.accept(detail.id);
                    if (r.ok) {
                      const inv = await invalidateCollaborativeDocuments(detail.projectId, null, async () => {
                        const { data } = await (supabase as any).auth.getSession();
                        return data?.session?.access_token ?? null;
                      });
                      if (inv.attempted && !inv.ok) {
                        setActionError('Accepted, but live document invalidation could not be confirmed. Collaborators should reopen files.');
                      }
                    }
                    if (r.ok) await openContribution(detail.id);
                    return r;
                  })
                }
              >
                Accept and integrate
              </Button>
            )}
            {canClose && (
              <Button
                size="sm"
                variant="secondary"
                loading={actionLoading}
                onClick={() =>
                  runAction(async () => {
                    const r = await contributionService.close(detail.id);
                    if (r.ok) await openContribution(detail.id);
                    return r;
                  })
                }
              >
                Close
              </Button>
            )}
          </div>

          <div className="version-history__files">
            <h4 className="version-history__files-title">Discussion</h4>
            <div className="prj-form" style={{ marginBottom: 8 }}>
              <Textarea
                label={replyTo ? 'Reply' : 'Add a comment'}
                rows={3}
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <Button
                  size="sm"
                  loading={commentSubmitting}
                  disabled={!commentBody.trim()}
                  onClick={async () => {
                    setCommentSubmitting(true);
                    const r = await contributionService.addComment(detail.id, commentBody.trim(), null, null, replyTo);
                    setCommentSubmitting(false);
                    if (r.ok) {
                      setCommentBody('');
                      setReplyTo(null);
                      const cr = await contributionService.listComments(detail.id);
                      if (cr.ok) setComments(cr.data);
                    } else {
                      setActionError(r.error.message);
                    }
                  }}
                >
                  Comment
                </Button>
                {replyTo && (
                  <Button size="sm" variant="ghost" onClick={() => setReplyTo(null)}>
                    Cancel reply
                  </Button>
                )}
              </div>
            </div>
            {comments.length === 0 ? (
              <p className="version-history__files-empty">No comments yet.</p>
            ) : (
              <ul className="version-history__file-list">
                {comments.map((c) => (
                  <li key={c.id} className="version-history__file">
                    <div className="version-history__file-head">
                      <span className="version-history__file-path">{c.authorName}</span>
                      {c.resolvedAt && <Badge tone="accent">Resolved</Badge>}
                    </div>
                    {c.filePath && (
                      <div className="version-history__file-meta">
                        <span className="mono">{c.filePath}</span>
                        {c.lineNumber ? <span> line {c.lineNumber}</span> : null}
                      </div>
                    )}
                    <p className="version-history__files-empty">{c.body}</p>
                    <div className="version-history__file-meta">
                      <time dateTime={c.createdAt}>{formatRelativeDate(c.createdAt)}</time>
                      <button type="button" className="version-history__filter" onClick={() => setReplyTo(c.id)}>
                        Reply
                      </button>
                      {!c.resolvedAt && (
                        <button
                          type="button"
                          className="version-history__filter"
                          onClick={async () => {
                            const r = await contributionService.resolveComment(c.id, true);
                            if (r.ok) {
                              const cr = await contributionService.listComments(detail.id);
                              if (cr.ok) setComments(cr.data);
                            }
                          }}
                        >
                          Resolve
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <Modal
          open={false}
          onClose={() => {}}
          title=""
        >
          <div />
        </Modal>
      </div>
    );
  }

  // List view
  return (
    <div className="version-history">
      <div className="version-history__head">
        <h2 className="version-history__title">Contributions</h2>
        <div className="version-history__head-actions">
          {canEdit && (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              New contribution
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => void loadList()}>
            Refresh
          </Button>
        </div>
      </div>

      {contributions.length === 0 ? (
        <EmptyState
          compact
          title="No contributions yet"
          description="Create a contribution to propose changes for review."
        />
      ) : (
        <ul className="version-history__list">
          {contributions.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="version-history__item"
                onClick={() => void openContribution(c.id)}
              >
                <div className="version-history__item-head">
                  <Badge tone={STATUS_TONE[c.status] ?? 'neutral'}>{c.status.replace('_', ' ')}</Badge>
                  <span className="version-history__item-title">{c.title}</span>
                </div>
                <div className="version-history__item-meta">
                  <span>{c.authorName}</span>
                  <span aria-hidden="true">·</span>
                  <time dateTime={c.createdAt}>{formatRelativeDate(c.createdAt)}</time>
                  <span aria-hidden="true">·</span>
                  <span>{c.fileCount} files</span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}

      <Modal
        open={createOpen}
        onClose={() => (creating ? undefined : setCreateOpen(false))}
        title="New contribution"
        description="Capture the current project files as a proposed change."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)} disabled={creating}>
              Cancel
            </Button>
            <Button loading={creating} onClick={() => void handleCreate()} disabled={!createTitle.trim()}>
              Create
            </Button>
          </>
        }
      >
        <div className="prj-form">
          {createError && (
            <div className="version-history__banner"><span>{createError}</span></div>
          )}
          <Input
            label="Title"
            value={createTitle}
            autoFocus
            maxLength={160}
            onChange={(e) => setCreateTitle(e.target.value)}
          />
          <Textarea
            label="Description"
            rows={3}
            value={createDescription}
            onChange={(e) => setCreateDescription(e.target.value)}
          />
        </div>
      </Modal>
    </div>
  );
}

