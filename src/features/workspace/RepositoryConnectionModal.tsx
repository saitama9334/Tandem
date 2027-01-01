import { useEffect, useState } from 'react';
import type {
  InspectRepositoryPreview,
  RepositoryConnection,
  RepositoryImportResult,
} from '@/types/models';
import { repositoryService } from '@/services';
import { Alert, Button, EmptyState, Input, Modal, Skeleton } from '@/components/ui';
import { formatDate } from '@/lib/format';
import { RepositoryBranchesPanel } from './RepositoryBranchesPanel';
import { RepositoryWorkflowPanel } from './RepositoryWorkflowPanel';
import { GitHubIntegrationPanel } from './GitHubIntegrationPanel';

interface RepositoryConnectionModalProps {
  open: boolean;
  projectId: string;
  canManage: boolean;
  canEdit: boolean;
  hasUnsavedChanges: boolean;
  onClose(): void;
  onConnected(): void;
  onWorkspaceChanged(): void;
}

export function RepositoryConnectionModal({
  open,
  projectId,
  canManage,
  canEdit,
  hasUnsavedChanges,
  onClose,
  onConnected,
  onWorkspaceChanged,
}: RepositoryConnectionModalProps) {
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connection, setConnection] = useState<RepositoryConnection | null>(null);
  const [remoteUrl, setRemoteUrl] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [preview, setPreview] = useState<InspectRepositoryPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [result, setResult] = useState<RepositoryImportResult | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setLoadError(null);
    setConnection(null);
    setPreview(null);
    setError(null);
    setResult(null);
    setRemoteUrl('');
    repositoryService.getConnection(projectId).then((res) => {
      if (!active) return;
      setLoading(false);
      if (!res.ok) {
        setLoadError(res.error.message);
        return;
      }
      setConnection(res.data);
    });
    return () => {
      active = false;
    };
  }, [open, projectId]);

  async function handleInspect() {
    const url = remoteUrl.trim();
    if (!url) {
      setError('Enter a repository URL.');
      return;
    }
    setInspecting(true);
    setError(null);
    setPreview(null);
    const res = await repositoryService.inspect(url, projectId);
    setInspecting(false);
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    setPreview(res.data);
  }

  async function handleConnect() {
    if (!preview) return;
    setConnecting(true);
    setError(null);
    const res = await repositoryService.importRepository(projectId, preview.remoteUrl);
    setConnecting(false);
    if (!res.ok) {
      const conflictText =
        res.error.conflicts && res.error.conflicts.length > 0
          ? ` Conflicts: ${res.error.conflicts.slice(0, 5).join(', ')}${
              res.error.conflicts.length > 5 ? ` and ${res.error.conflicts.length - 5} more` : ''
            }.`
          : '';
      setError(res.error.message + conflictText);
      return;
    }
    setResult(res.data);
    setConnection(res.data.connection);
    onConnected();
  }

  const conflicts = preview?.conflicts ?? [];
  const blocked = conflicts.length > 0;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!connecting) onClose();
      }}
      title="Git repository"
      description="Connect a Git repository to this project and manage its local branches. Workspace files follow the selected branch. Ongoing sync is not part of this phase."
      footer={
        <Button variant="secondary" onClick={onClose} disabled={connecting}>
          Close
        </Button>
      }
    >
      {loading && <Skeleton height={120} radius={10} />}

      {!loading && loadError && (
        <Alert tone="danger" title="Could not load the repository connection">
          {loadError}
        </Alert>
      )}

      {!loading && !loadError && result && (
        <div className="prj-form">
          <Alert tone="info" title="Repository connected">
            <div className="prj-form" style={{ gap: 4 }}>
              <span>
                Imported {result.importedFiles} {result.importedFiles === 1 ? 'file' : 'files'} from{' '}
                <strong>{result.connection.name}</strong>.
              </span>
              <span>
                Default branch: <span className="mono">{result.defaultBranch}</span>
              </span>
              {result.isEmpty && <span>The repository was empty. No files were imported.</span>}
              {result.initialVersionId && <span>An initial named version was created.</span>}
              {result.warnings.map((warning) => (
                <span key={warning}>{warning}</span>
              ))}
            </div>
          </Alert>
          <Alert tone="info" title="One working copy">
            The workspace files are the working copy of the selected branch. Review changes, stage
            files and commit them below.
          </Alert>
          <RepositoryBranchesPanel
            projectId={projectId}
            canEdit={canEdit}
            hasUnsavedChanges={hasUnsavedChanges}
            onSwitched={() => onWorkspaceChanged()}
          />
          <RepositoryWorkflowPanel
            projectId={projectId}
            canEdit={canEdit}
            hasUnsavedChanges={hasUnsavedChanges}
          />
        </div>
      )}

      {!loading && !loadError && !result && connection && (
        <div className="prj-form">
          <GitHubIntegrationPanel projectId={projectId} canManage={canManage} />
          <Alert tone="info" title="Connected repository">
            <div className="prj-form" style={{ gap: 4 }}>
              <span>
                <strong>{connection.name}</strong>
                {connection.owner ? ` by ${connection.owner}` : ''}
              </span>
              <span className="mono" style={{ wordBreak: 'break-all' }}>
                {connection.remoteUrl}
              </span>
              <span>
                Default branch: <span className="mono">{connection.defaultBranch}</span>
              </span>
              <span>Status: {connection.status}</span>
              {connection.lastSyncedAt && (
                <span>Last imported: {formatDate(connection.lastSyncedAt)}</span>
              )}
            </div>
          </Alert>
          <Alert tone="info" title="One source of truth">
            The workspace files are the working copy. Commits stay in Tandem repository storage until
            you push them to the connected remote.
          </Alert>
          <RepositoryBranchesPanel
            projectId={projectId}
            canEdit={canEdit}
            hasUnsavedChanges={hasUnsavedChanges}
            onSwitched={() => onWorkspaceChanged()}
          />
          <RepositoryWorkflowPanel
            projectId={projectId}
            canEdit={canEdit}
            hasUnsavedChanges={hasUnsavedChanges}
          />
        </div>
      )}

      {!loading && !loadError && !result && !connection && (
        <div className="prj-form">
          <EmptyState
            compact
            title="No repository connected."
            description="Connect a repository to manage branches and changes."
          />
          {!canManage ? (
            <Alert tone="info" title="Owner or admin required">
              Only the project owner or an admin can connect a Git repository to this project.
            </Alert>
          ) : (
            <>
              {error && (
                <Alert tone="danger" title="Repository connection">
                  {error}
                </Alert>
              )}
              <Input
                label="Repository URL"
                placeholder="https://github.com/owner/repo.git"
                value={remoteUrl}
                spellCheck={false}
                autoCapitalize="off"
                maxLength={500}
                onChange={(event) => {
                  setRemoteUrl(event.target.value);
                  setPreview(null);
                  if (error) setError(null);
                }}
                hint="Use a public https, ssh or git@ URL. Do not include a password or token."
              />
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  loading={inspecting}
                  disabled={!remoteUrl.trim() || connecting}
                  onClick={() => void handleInspect()}
                >
                  Check repository
                </Button>
              </div>

              {preview && (
                <>
                  <Alert
                    tone={preview.isEmpty ? 'warn' : 'info'}
                    title={preview.isEmpty ? 'The repository is empty' : 'Repository checked'}
                  >
                    <div className="prj-form" style={{ gap: 4 }}>
                      <span>
                        <strong>{preview.name}</strong>
                        {preview.owner ? ` by ${preview.owner}` : ''}
                      </span>
                      <span>
                        Default branch: <span className="mono">{preview.defaultBranch}</span>
                      </span>
                      <span>
                        {preview.branches.length}{' '}
                        {preview.branches.length === 1 ? 'branch' : 'branches'} ·{' '}
                        {preview.commitCount} {preview.commitCount === 1 ? 'commit' : 'commits'} ·{' '}
                        {preview.fileCount} {preview.fileCount === 1 ? 'file' : 'files'}
                      </span>
                    </div>
                  </Alert>

                  {conflicts.length > 0 && (
                    <Alert tone="danger" title="Import blocked by conflicts">
                      <div className="prj-form" style={{ gap: 4 }}>
                        <span>
                          These paths already exist in this project:{' '}
                          <span className="mono">
                            {conflicts.slice(0, 6).join(', ')}
                            {conflicts.length > 6 ? ` and ${conflicts.length - 6} more` : ''}
                          </span>
                          .
                        </span>
                        <span>
                          Rename or remove the existing project files before connecting. Nothing has
                          been changed.
                        </span>
                      </div>
                    </Alert>
                  )}

                  {conflicts.length === 0 && !preview.isEmpty && (
                    <Alert tone="info" title="What will happen">
                      <div className="prj-form" style={{ gap: 4 }}>
                        <span>
                          {preview.fileCount} {preview.fileCount === 1 ? 'file' : 'files'} from{' '}
                          <span className="mono">{preview.defaultBranch}</span> will be added to this
                          project. Existing files stay as they are.
                        </span>
                        <span>
                          Full Git history and branches are kept in Tandem repository storage. Changes
                          in Tandem do not push to the remote repository yet.
                        </span>
                      </div>
                    </Alert>
                  )}

                  {preview.isEmpty && (
                    <Alert tone="info" title="No files to import">
                      The repository has no files. Connecting saves the repository link and an empty
                      repository.
                    </Alert>
                  )}

                  <div>
                    <Button
                      loading={connecting}
                      disabled={blocked || inspecting}
                      onClick={() => void handleConnect()}
                    >
                      {preview.isEmpty ? 'Connect empty repository' : 'Connect repository'}
                    </Button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
