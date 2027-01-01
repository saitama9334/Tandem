import { useEffect, useState } from 'react';
import { GitBranch, Plus, RotateCw } from 'lucide-react';
import type { BranchListResult, BranchSwitchResult, ServiceError } from '@/types/models';
import { repositoryService } from '@/services';
import { Alert, Badge, Button, Input, Select, Skeleton } from '@/components/ui';
import { cn } from '@/lib/cn';

interface RepositoryBranchesPanelProps {
  projectId: string;
  canEdit: boolean;
  hasUnsavedChanges: boolean;
  onSwitched(result: BranchSwitchResult): void;
}

type PendingAction = 'switch' | 'create' | 'rename' | 'delete' | null;

export function RepositoryBranchesPanel({
  projectId,
  canEdit,
  hasUnsavedChanges,
  onSwitched,
}: RepositoryBranchesPanelProps) {
  const [data, setData] = useState<BranchListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [conflictDetails, setConflictDetails] = useState<Array<{ path: string; reason: string }>>([]);
  const [success, setSuccess] = useState<string | null>(null);

  const [selectedBranch, setSelectedBranch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState('');
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameName, setRenameName] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);

  async function loadBranches() {
    setLoading(true);
    setLoadError(null);
    const result = await repositoryService.listBranches(projectId);
    setLoading(false);
    if (!result.ok) {
      setLoadError(result.error.message);
      return;
    }
    setData(result.data);
    setSelectedBranch(result.data.currentBranch ?? '');
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    setData(null);
    setActionError(null);
    setConflictDetails([]);
    setSuccess(null);
    setCreateOpen(false);
    setRenameTarget(null);
    setDeleteTarget(null);
    repositoryService.listBranches(projectId).then((result) => {
      if (!active) return;
      setLoading(false);
      if (!result.ok) {
        setLoadError(result.error.message);
        return;
      }
      setData(result.data);
      setSelectedBranch(result.data.currentBranch ?? '');
    });
    return () => {
      active = false;
    };
  }, [projectId]);

  function clearFeedback() {
    setActionError(null);
    setConflictDetails([]);
    setSuccess(null);
  }

  function showFailure(error: ServiceError) {
    setSuccess(null);
    setActionError(error.message);
    setConflictDetails(error.conflictDetails ?? []);
  }

  async function handleSwitch() {
    if (!data || pending !== null) return;
    const target = selectedBranch;
    if (!target || target === data.currentBranch) return;
    if (hasUnsavedChanges) {
      clearFeedback();
      setActionError('Save or discard your open editor changes before switching branches.');
      return;
    }
    clearFeedback();
    setPending('switch');
    const result = await repositoryService.switchBranch(projectId, target);
    setPending(null);
    if (!result.ok) {
      showFailure(result.error);
      return;
    }
    const nextData: BranchListResult = {
      defaultBranch: result.data.defaultBranch,
      currentBranch: result.data.currentBranch,
      branches: result.data.branches,
    };
    setData(nextData);
    setSelectedBranch(result.data.currentBranch ?? '');
    const changes = result.data.workspaceChanges;
    const parts: string[] = [];
    if (changes.added > 0) parts.push(`${changes.added} added`);
    if (changes.updated > 0) parts.push(`${changes.updated} updated`);
    if (changes.deleted > 0) parts.push(`${changes.deleted} deleted`);
    const changedText = parts.length > 0 ? ` Workspace files: ${parts.join(', ')}.` : '';
    const keptText =
      result.data.preservedChanges > 0
        ? ` ${result.data.preservedChanges} uncommitted workspace ${
            result.data.preservedChanges === 1 ? 'change was' : 'changes were'
          } kept.`
        : '';
    setSuccess(
      result.data.switched
        ? `Switched from "${result.data.previousBranch}" to "${result.data.currentBranch}".${changedText}${keptText}`
        : `Already on "${result.data.currentBranch}".`,
    );
    if (result.data.switched) onSwitched(result.data);
  }

  async function handleCreate() {
    if (pending !== null) return;
    const name = createName.trim();
    if (!name) {
      clearFeedback();
      setActionError('Enter a branch name.');
      return;
    }
    clearFeedback();
    setPending('create');
    const result = await repositoryService.createBranch(projectId, name);
    setPending(null);
    if (!result.ok) {
      showFailure(result.error);
      return;
    }
    setData(result.data);
    setCreateOpen(false);
    setCreateName('');
    setSuccess(`Created branch "${name}".`);
  }

  async function handleRename() {
    if (pending !== null || !renameTarget) return;
    const newName = renameName.trim();
    if (!newName) {
      clearFeedback();
      setActionError('Enter a new branch name.');
      return;
    }
    if (newName === renameTarget) {
      clearFeedback();
      setActionError('Choose a different branch name.');
      return;
    }
    clearFeedback();
    setPending('rename');
    const result = await repositoryService.renameBranch(projectId, renameTarget, newName);
    setPending(null);
    if (!result.ok) {
      showFailure(result.error);
      return;
    }
    setData(result.data);
    setSelectedBranch(result.data.currentBranch ?? '');
    setRenameTarget(null);
    setRenameName('');
    setSuccess(`Renamed branch to "${newName}".`);
  }

  async function handleDelete() {
    if (pending !== null || !deleteTarget) return;
    clearFeedback();
    setPending('delete');
    const result = await repositoryService.deleteBranch(projectId, deleteTarget);
    setPending(null);
    if (!result.ok) {
      showFailure(result.error);
      return;
    }
    setData(result.data);
    setSelectedBranch(result.data.currentBranch ?? '');
    setSuccess(`Deleted branch "${deleteTarget}".`);
    setDeleteTarget(null);
  }

  const busy = pending !== null;
  const branches = data?.branches ?? [];

  return (
    <section className="repo-branches" aria-label="Git branches">
      <div className="repo-branches__head">
        <h3 className="repo-branches__title">
          <GitBranch size={15} aria-hidden="true" />
          Branches
        </h3>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          iconLeft={<RotateCw size={13} aria-hidden="true" />}
          loading={loading}
          disabled={busy}
          onClick={() => void loadBranches()}
        >
          Refresh
        </Button>
      </div>

      {loading && !data && <Skeleton height={96} radius={10} />}

      {!loading && loadError && !data && (
        <Alert
          tone="danger"
          title="Branches could not be loaded"
          action={
            <Button size="sm" variant="secondary" onClick={() => void loadBranches()}>
              Try again
            </Button>
          }
        >
          {loadError}
        </Alert>
      )}

      {data && (
        <>
          {data.currentBranch ? (
            <div className="repo-branches__current">
              <span>Current branch</span>
              <Badge tone="accent">{data.currentBranch}</Badge>
              {data.currentBranch === data.defaultBranch && <Badge tone="outline">Default</Badge>}
            </div>
          ) : (
            <Alert tone="info" title="No branches yet">
              This repository is empty. A branch can be created after the first commit.
            </Alert>
          )}

          {branches.length > 0 && (
            <>
              {canEdit && data.currentBranch && (
                <div className="repo-branches__switch">
                  <Select
                    label="Switch to branch"
                    value={selectedBranch}
                    disabled={busy}
                    onChange={(event) => setSelectedBranch(event.target.value)}
                  >
                    {branches.map((branch) => (
                      <option key={branch.name} value={branch.name}>
                        {branch.name}
                        {branch.isDefault ? ' (default)' : ''}
                        {branch.isCurrent ? ' (current)' : ''}
                      </option>
                    ))}
                  </Select>
                  <Button
                    type="button"
                    variant="secondary"
                    loading={pending === 'switch'}
                    disabled={
                      busy ||
                      !selectedBranch ||
                      selectedBranch === data.currentBranch ||
                      hasUnsavedChanges
                    }
                    onClick={() => void handleSwitch()}
                  >
                    Switch branch
                  </Button>
                </div>
              )}

              {canEdit && hasUnsavedChanges && (
                <p className="repo-branches__hint">
                  Save or discard your open editor changes before switching branches. Saved workspace
                  changes that do not conflict with the target branch are kept.
                </p>
              )}

              <ul className="repo-branches__list">
                {branches.map((branch) => (
                  <li
                    key={branch.name}
                    className={cn('repo-branches__item', branch.isCurrent && 'is-current')}
                  >
                    <span className="repo-branches__name mono">{branch.name}</span>
                    <span className="repo-branches__badges">
                      {branch.isCurrent && <Badge tone="accent">Current</Badge>}
                      {branch.isDefault && <Badge tone="outline">Default</Badge>}
                    </span>
                    {canEdit && !branch.isDefault && (
                      <span className="repo-branches__actions">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => {
                            clearFeedback();
                            setDeleteTarget(null);
                            setRenameTarget(branch.name);
                            setRenameName(branch.name);
                          }}
                        >
                          Rename
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busy || branch.isCurrent}
                          title={
                            branch.isCurrent
                              ? 'Switch to another branch before deleting this one.'
                              : undefined
                          }
                          onClick={() => {
                            clearFeedback();
                            setRenameTarget(null);
                            setDeleteTarget(branch.name);
                          }}
                        >
                          Delete
                        </Button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>

              {canEdit && !createOpen && (
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    iconLeft={<Plus size={14} aria-hidden="true" />}
                    disabled={busy}
                    onClick={() => {
                      clearFeedback();
                      setRenameTarget(null);
                      setDeleteTarget(null);
                      setCreateName('');
                      setCreateOpen(true);
                    }}
                  >
                    Create branch
                  </Button>
                </div>
              )}

              {canEdit && createOpen && (
                <div className="repo-branches__form">
                  <Input
                    label="New branch name"
                    placeholder="for example feature/login"
                    value={createName}
                    autoFocus
                    spellCheck={false}
                    autoCapitalize="off"
                    maxLength={200}
                    disabled={busy}
                    onChange={(event) => setCreateName(event.target.value)}
                  />
                  <div className="repo-branches__form-actions">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        setCreateOpen(false);
                        setCreateName('');
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      loading={pending === 'create'}
                      disabled={busy || !createName.trim()}
                      onClick={() => void handleCreate()}
                    >
                      Create branch
                    </Button>
                  </div>
                </div>
              )}

              {canEdit && renameTarget && (
                <div className="repo-branches__form">
                  <Input
                    label={`Rename "${renameTarget}"`}
                    value={renameName}
                    autoFocus
                    spellCheck={false}
                    autoCapitalize="off"
                    maxLength={200}
                    disabled={busy}
                    onChange={(event) => setRenameName(event.target.value)}
                  />
                  <div className="repo-branches__form-actions">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        setRenameTarget(null);
                        setRenameName('');
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      loading={pending === 'rename'}
                      disabled={busy || !renameName.trim()}
                      onClick={() => void handleRename()}
                    >
                      Rename branch
                    </Button>
                  </div>
                </div>
              )}

              {canEdit && deleteTarget && (
                <Alert
                  tone="danger"
                  title={`Delete branch "${deleteTarget}"?`}
                  action={
                    <div className="repo-branches__form-actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => setDeleteTarget(null)}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="danger"
                        loading={pending === 'delete'}
                        disabled={busy}
                        onClick={() => void handleDelete()}
                      >
                        Delete branch
                      </Button>
                    </div>
                  }
                >
                  This removes the local branch from Tandem repository storage. This cannot be undone.
                </Alert>
              )}
            </>
          )}

          {!canEdit && (
            <Alert tone="info" title="Read-only branches">
              You can see branches, but only project editors can switch, create, rename or delete them.
            </Alert>
          )}

          {success && (
            <Alert tone="success" title="Branches updated">
              {success}
            </Alert>
          )}

          {actionError && (
            <Alert tone="danger" title="Branch action could not be completed">
              <div className="repo-branches__error">
                <span>{actionError}</span>
                {conflictDetails.length > 0 && (
                  <ul className="repo-branches__conflicts">
                    {conflictDetails.slice(0, 6).map((conflict) => (
                      <li key={conflict.path}>
                        <span className="mono">{conflict.path}</span>: {conflict.reason}
                      </li>
                    ))}
                    {conflictDetails.length > 6 && (
                      <li>and {conflictDetails.length - 6} more conflicts.</li>
                    )}
                  </ul>
                )}
              </div>
            </Alert>
          )}
        </>
      )}
    </section>
  );
}
