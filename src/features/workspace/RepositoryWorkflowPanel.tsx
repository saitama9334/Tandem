import { useEffect, useState, type ReactElement } from 'react';
import { GitCommit, Minus, Plus, RotateCw, Upload } from 'lucide-react';
import type {
  GitChangesResult,
  GitCommitRef,
  GitPushResult,
  GitWorkspaceChange,
} from '@/types/models';
import { repositoryService } from '@/services';
import { Alert, Badge, Button, Skeleton, Textarea } from '@/components/ui';
import { formatRelativeDate } from '@/lib/format';

interface RepositoryWorkflowPanelProps {
  projectId: string;
  canEdit: boolean;
  hasUnsavedChanges: boolean;
}

const HISTORY_PAGE_SIZE = 10;

type PendingAction =
  | 'stage-one'
  | 'stage-all'
  | 'unstage-one'
  | 'unstage-all'
  | 'commit'
  | 'push'
  | 'refresh'
  | 'history'
  | null;

const changeTone: Record<GitWorkspaceChange['type'], 'info' | 'warn' | 'danger' | 'outline'> = {
  added: 'info',
  modified: 'warn',
  deleted: 'danger',
  renamed: 'outline',
};

const changeLabel: Record<GitWorkspaceChange['type'], string> = {
  added: 'Added',
  modified: 'Modified',
  deleted: 'Deleted',
  renamed: 'Renamed',
};

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function RepositoryWorkflowPanel({
  projectId,
  canEdit,
  hasUnsavedChanges,
}: RepositoryWorkflowPanelProps) {
  const [changes, setChanges] = useState<GitChangesResult | null>(null);
  const [changesLoading, setChangesLoading] = useState(true);
  const [changesError, setChangesError] = useState<string | null>(null);

  const [commits, setCommits] = useState<GitCommitRef[]>([]);
  const [commitsLoading, setCommitsLoading] = useState(true);
  const [commitsError, setCommitsError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);

  const [pending, setPending] = useState<PendingAction>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pushResult, setPushResult] = useState<GitPushResult | null>(null);

  async function refreshChanges(): Promise<GitChangesResult | null> {
    setChangesLoading(true);
    setChangesError(null);
    const result = await repositoryService.getChanges(projectId);
    setChangesLoading(false);
    if (!result.ok) {
      setChangesError(result.error.message);
      return null;
    }
    setChanges(result.data);
    return result.data;
  }

  async function loadHistory(first: boolean) {
    const offset = first ? 0 : commits.length;
    if (first) {
      setCommitsLoading(true);
      setCommitsError(null);
    }
    const result = await repositoryService.listCommits(projectId, {
      limit: HISTORY_PAGE_SIZE,
      offset,
    });
    if (first) setCommitsLoading(false);
    if (!result.ok) {
      if (first) setCommits([]);
      setCommitsError(result.error.message);
      return;
    }
    setHasMore(result.data.hasMore);
    if (first) {
      setCommits(result.data.commits);
    } else {
      setCommits((prev) => {
        const seen = new Set(prev.map((commit) => commit.sha));
        return [...prev, ...result.data.commits.filter((commit) => !seen.has(commit.sha))];
      });
    }
  }

  useEffect(() => {
    let active = true;
    setChanges(null);
    setChangesError(null);
    setChangesLoading(true);
    setCommits([]);
    setCommitsError(null);
    setCommitsLoading(true);
    setHasMore(false);
    setError(null);
    setNotice(null);
    setPushResult(null);
    setMessage('');
    setPending(null);

    repositoryService.getChanges(projectId).then((result) => {
      if (!active) return;
      setChangesLoading(false);
      if (!result.ok) {
        setChangesError(result.error.message);
        return;
      }
      setChanges(result.data);
    });
    repositoryService
      .listCommits(projectId, { limit: HISTORY_PAGE_SIZE, offset: 0 })
      .then((result) => {
        if (!active) return;
        setCommitsLoading(false);
        if (!result.ok) {
          setCommitsError(result.error.message);
          return;
        }
        setCommits(result.data.commits);
        setHasMore(result.data.hasMore);
      });

    return () => {
      active = false;
    };
    // Only reload when the project changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  function clearFeedback() {
    setError(null);
    setNotice(null);
  }

  async function handleRefresh() {
    if (pending !== null) return;
    clearFeedback();
    setPending('refresh');
    await refreshChanges();
    await loadHistory(true);
    setPending(null);
  }

  async function handleStage(input: { path?: string; all?: boolean }, action: PendingAction) {
    if (pending !== null) return;
    clearFeedback();
    setPending(action);
    const result = await repositoryService.stage(projectId, input);
    setPending(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setChanges(result.data);
  }

  async function handleUnstage(input: { path?: string; all?: boolean }, action: PendingAction) {
    if (pending !== null) return;
    clearFeedback();
    setPending(action);
    const result = await repositoryService.unstage(projectId, input);
    setPending(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setChanges(result.data);
  }

  async function handleCommit() {
    if (pending !== null || !changes) return;
    const trimmed = message.trim();
    if (!trimmed) {
      clearFeedback();
      setError('Enter a commit message.');
      return;
    }
    if (changes.staged.length === 0) {
      clearFeedback();
      setError('Stage at least one change before committing.');
      return;
    }
    clearFeedback();
    setPending('commit');
    const result = await repositoryService.commit(
      projectId,
      message,
      changes.headSha ?? undefined,
    );
    if (!result.ok) {
      setPending(null);
      setError(result.error.message);
      // A branch conflict or stale state is resolved by reloading the changes.
      if (result.error.code === 'branch_ref_conflict') void refreshChanges();
      return;
    }
    setMessage('');
    setPushResult(null);
    setNotice(
      `Created commit ${shortSha(result.data.sha)} on "${result.data.branch}" (${result.data.filesChanged} ${
        result.data.filesChanged === 1 ? 'file' : 'files'
      }).`,
    );
    await refreshChanges();
    await loadHistory(true);
    setPending(null);
  }

  async function handlePush() {
    if (pending !== null || !changes) return;
    clearFeedback();
    setPending('push');
    const result = await repositoryService.push(projectId, changes.branch);
    setPending(null);
    if (!result.ok) {
      setPushResult(null);
      setError(result.error.message);
      return;
    }
    setPushResult(result.data);
    setNotice(
      result.data.upToDate
        ? `Remote branch "${result.data.branch}" is already up to date.`
        : `Pushed "${result.data.branch}" (${shortSha(result.data.commitSha)}) to ${result.data.remoteUrl}.`,
    );
  }

  const busy = pending !== null;
  const writeBlocked = !canEdit || hasUnsavedChanges;
  const staged = changes?.staged ?? [];
  const unstaged = changes?.unstaged ?? [];
  const currentBranch = changes?.currentBranch ?? changes?.branch ?? null;

  function renderChanges(
    items: GitWorkspaceChange[],
    section: 'staged' | 'unstaged',
  ): ReactElement {
    const isStaged = section === 'staged';
    const action: PendingAction = isStaged ? 'unstage-one' : 'stage-one';
    return (
      <ul className="repo-workflow__list">
        {items.map((change) => (
          <li key={`${change.type}:${change.path}`} className="repo-workflow__item">
            <Badge tone={changeTone[change.type]}>{changeLabel[change.type]}</Badge>
            <span className="repo-workflow__path mono">
              {change.fromPath ? `${change.fromPath} → ${change.path}` : change.path}
            </span>
            {canEdit && (
              <span className="repo-workflow__actions">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  iconLeft={
                    isStaged ? (
                      <Minus size={13} aria-hidden="true" />
                    ) : (
                      <Plus size={13} aria-hidden="true" />
                    )
                  }
                  disabled={busy || hasUnsavedChanges}
                  onClick={() =>
                    isStaged
                      ? void handleUnstage({ path: change.path }, action)
                      : void handleStage({ path: change.path }, action)
                  }
                >
                  {isStaged ? 'Unstage' : 'Stage'}
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section className="repo-workflow" aria-label="Commit and push workflow">
      <div className="repo-workflow__head">
        <h3 className="repo-workflow__title">
          <GitCommit size={15} aria-hidden="true" />
          Changes and commits
        </h3>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          iconLeft={<RotateCw size={13} aria-hidden="true" />}
          loading={pending === 'refresh'}
          disabled={busy}
          onClick={() => void handleRefresh()}
        >
          Refresh
        </Button>
      </div>

      {changesLoading && !changes && <Skeleton height={120} radius={10} />}

      {!changesLoading && changesError && !changes && (
        <Alert
          tone="danger"
          title="Changes could not be loaded"
          action={
            <Button size="sm" variant="secondary" onClick={() => void handleRefresh()}>
              Try again
            </Button>
          }
        >
          {changesError}
        </Alert>
      )}

      {changes && (
        <>
          <div className="repo-workflow__branch">
            <span>Comparing workspace with branch</span>
            <Badge tone="accent">{currentBranch ?? changes.branch}</Badge>
            {changes.headSha && (
              <Badge tone="outline">HEAD {shortSha(changes.headSha)}</Badge>
            )}
          </div>

          {hasUnsavedChanges && canEdit && (
            <p className="repo-workflow__hint">
              Save open editor changes before staging or committing. Only saved workspace files are
              reviewed.
            </p>
          )}

          {changes.clean ? (
            <Alert tone="info" title="No changes">
              The workspace matches the selected branch. Edit or add files to see changes here.
            </Alert>
          ) : (
            <>
              <div className="repo-workflow__section">
                <div className="repo-workflow__section-head">
                  <h4>Staged changes ({staged.length})</h4>
                  {canEdit && staged.length > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void handleUnstage({ all: true }, 'unstage-all')}
                    >
                      Unstage all
                    </Button>
                  )}
                </div>
                {staged.length > 0 ? (
                  renderChanges(staged, 'staged')
                ) : (
                  <p className="repo-workflow__empty">No staged changes yet.</p>
                )}
              </div>

              <div className="repo-workflow__section">
                <div className="repo-workflow__section-head">
                  <h4>Unstaged changes ({unstaged.length})</h4>
                  {canEdit && unstaged.length > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy || hasUnsavedChanges}
                      onClick={() => void handleStage({ all: true }, 'stage-all')}
                    >
                      Stage all
                    </Button>
                  )}
                </div>
                {unstaged.length > 0 ? (
                  renderChanges(unstaged, 'unstaged')
                ) : (
                  <p className="repo-workflow__empty">No unstaged changes.</p>
                )}
              </div>
            </>
          )}

          {canEdit && (
            <div className="repo-workflow__commit">
              <Textarea
                label="Commit message"
                rows={3}
                placeholder="Describe what changed"
                value={message}
                maxLength={2000}
                disabled={busy}
                onChange={(event) => setMessage(event.target.value)}
                hint="Only staged changes are committed."
              />
              <div className="repo-workflow__commit-actions">
                <Button
                  type="button"
                  loading={pending === 'commit'}
                  disabled={
                    busy || writeBlocked || staged.length === 0 || message.trim().length === 0
                  }
                  onClick={() => void handleCommit()}
                >
                  Commit staged changes
                </Button>
              </div>
            </div>
          )}

          {!canEdit && (
            <Alert tone="info" title="Read-only changes">
              You can review workspace changes and history, but only project editors can stage,
              commit or push.
            </Alert>
          )}

          {canEdit && (
            <div className="repo-workflow__push">
              <div className="repo-workflow__section-head">
                <h4>Push</h4>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  iconLeft={<Upload size={13} aria-hidden="true" />}
                  loading={pending === 'push'}
                  disabled={busy || !changes.headSha}
                  onClick={() => void handlePush()}
                >
                  Push branch
                </Button>
              </div>
              <p className="repo-workflow__hint">
                Pushes "{changes.branch}" to the connected remote. Tandem never force-pushes. Push
                needs remote credentials when the remote requires sign-in.
              </p>
              {pushResult && (
                <p className="repo-workflow__push-status">
                  <span className="mono">{pushResult.branch}</span>
                  <span aria-hidden="true">·</span>
                  <span className="mono">{shortSha(pushResult.commitSha)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{pushResult.upToDate ? 'Already pushed' : 'Pushed'}</span>
                </p>
              )}
            </div>
          )}

          {notice && (
            <Alert tone="success" title="Repository updated">
              {notice}
            </Alert>
          )}
          {error && (
            <Alert tone="danger" title="Action could not be completed">
              {error}
            </Alert>
          )}
        </>
      )}

      <div className="repo-workflow__section">
        <div className="repo-workflow__section-head">
          <h4>
            Commits{currentBranch ? ` on ${currentBranch}` : ''}
          </h4>
        </div>
        {commitsLoading && commits.length === 0 && <Skeleton height={80} radius={10} />}
        {!commitsLoading && commitsError && (
          <Alert tone="danger" title="Commit history could not be loaded">
            {commitsError}
          </Alert>
        )}
        {!commitsLoading && !commitsError && commits.length === 0 && (
          <p className="repo-workflow__empty">No commits yet on this branch.</p>
        )}
        {commits.length > 0 && (
          <ul className="repo-workflow__list">
            {commits.map((commit) => (
              <li key={commit.sha} className="repo-workflow__commit-item">
                <div className="repo-workflow__commit-top">
                  <span className="repo-workflow__commit-subject">{commit.subject}</span>
                  <span className="mono repo-workflow__sha">{shortSha(commit.sha)}</span>
                </div>
                <div className="repo-workflow__commit-meta">
                  <span>{commit.authorName}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatRelativeDate(commit.committedAt)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {hasMore && (
          <div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={pending === 'history'}
              disabled={busy}
              onClick={() => {
                setPending('history');
                void loadHistory(false).finally(() => setPending(null));
              }}
            >
              Load more commits
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
