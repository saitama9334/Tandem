import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FolderPlus, GitBranch, Plus } from 'lucide-react';
import type { InspectRepositoryPreview, Project } from '@/types/models';
import { projectService, repositoryService } from '@/services';
import { Alert, Button, EmptyState, ErrorState, Input, Modal, Skeleton, Textarea } from '@/components/ui';
import { PageHeader } from '@/components/layout/PageHeader';
import { hasErrors, validateProject, type FieldErrors } from '@/lib/validation';
import { useProjects } from './useProjects';
import { ProjectCard } from './ProjectCard';

type ProjectSource = 'empty' | 'git';

export function ProjectsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { status, projects, error, reload } = useProjects();

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [source, setSource] = useState<ProjectSource>('empty');
  const [remoteUrl, setRemoteUrl] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [preview, setPreview] = useState<InspectRepositoryPreview | null>(null);
  const [gitError, setGitError] = useState<string | null>(null);

  const [toDelete, setToDelete] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Deep link from the dashboard: /app/projects?new=1 opens the create dialog.
  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setCreateOpen(true);
    }
  }, [searchParams]);

  function resetCreateForm() {
    setName('');
    setDescription('');
    setErrors({});
    setFormError(null);
    setSource('empty');
    setRemoteUrl('');
    setPreview(null);
    setGitError(null);
    setInspecting(false);
  }

  function closeCreate() {
    setCreateOpen(false);
    resetCreateForm();
    if (searchParams.get('new')) {
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
  }

  function openCreate() {
    resetCreateForm();
    setCreateOpen(true);
  }

  async function handleInspect() {
    const url = remoteUrl.trim();
    if (!url) {
      setGitError('Enter a repository URL.');
      return;
    }
    setInspecting(true);
    setGitError(null);
    setPreview(null);
    const result = await repositoryService.inspect(url);
    setInspecting(false);
    if (!result.ok) {
      setGitError(result.error.message);
      return;
    }
    setPreview(result.data);
    if (!name.trim()) setName(result.data.name.slice(0, 48));
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setGitError(null);
    const nextErrors = validateProject({ name, description });
    setErrors(nextErrors);
    if (hasErrors(nextErrors)) return;

    if (source === 'git') {
      const url = remoteUrl.trim();
      if (!preview || preview.remoteUrl !== url) {
        setGitError('Check the repository before importing.');
        return;
      }
      setCreating(true);
      const created = await projectService.create({ name, description });
      if (!created.ok) {
        setCreating(false);
        setFormError(created.error.message);
        return;
      }
      const projectId = created.data.id;
      const imported = await repositoryService.importRepository(projectId, url, {
        replaceStarterReadme: true,
      });
      if (imported.ok) {
        setCreating(false);
        setCreateOpen(false);
        resetCreateForm();
        navigate(`/app/projects/${projectId}`);
        return;
      }
      // The import failed. Remove the new empty project so the user can retry.
      const removed = await projectService.remove(projectId);
      setCreating(false);
      if (removed.ok) {
        setGitError(imported.error.message);
      } else {
        navigate(`/app/projects/${projectId}`);
      }
      return;
    }

    setCreating(true);
    const result = await projectService.create({ name, description });
    setCreating(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    setCreateOpen(false);
    resetCreateForm();
    navigate(`/app/projects/${result.data.id}`);
  }

  function requestDelete(project: Project) {
    setDeleteError(null);
    setToDelete(project);
  }

  async function confirmDelete() {
    if (!toDelete) return;
    setDeleting(true);
    setDeleteError(null);
    const result = await projectService.remove(toDelete.id);
    setDeleting(false);
    if (!result.ok) {
      setDeleteError(result.error.message);
      return;
    }
    setToDelete(null);
    await reload();
  }

  const hasProjects = status === 'ready' && projects.length > 0;
  const canSubmitImport = source !== 'git' || (preview !== null && preview.remoteUrl === remoteUrl.trim());

  return (
    <div>
      <PageHeader
        title="Projects"
        description="Projects you own or collaborate on. Access is checked in the database for every request."
        actions={
          <Button iconLeft={<Plus size={16} aria-hidden="true" />} onClick={openCreate}>
            New project
          </Button>
        }
      />

      {status === 'loading' && (
        <div className="prj-grid" aria-hidden="true">
          <Skeleton height={168} radius={14} />
          <Skeleton height={168} radius={14} />
          <Skeleton height={168} radius={14} />
        </div>
      )}

      {status === 'error' && (
        <ErrorState
          title="Projects could not be loaded"
          message={error ?? 'Try again in a moment.'}
          onRetry={() => void reload()}
        />
      )}

      {status === 'ready' && !hasProjects && (
        <EmptyState
          icon={<FolderPlus size={20} />}
          title="Create your first project"
          description="A project holds your files and workspace. It starts with a README, and you can open it right away."
          action={
            <Button iconLeft={<Plus size={16} aria-hidden="true" />} onClick={openCreate}>
              New project
            </Button>
          }
        />
      )}

      {hasProjects && (
        <>
          <p className="prj-count">
            {projects.length} {projects.length === 1 ? 'project' : 'projects'}
          </p>
          <div className="prj-grid">
            {projects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                onDelete={project.role === 'owner' ? requestDelete : undefined}
              />
            ))}
          </div>
        </>
      )}

      <Modal
        open={createOpen}
        onClose={closeCreate}
        title="New project"
        description={
          source === 'git'
            ? 'Create a project from an existing Git repository. The repository history is kept in Tandem repository storage.'
            : 'Give the project a name. You can change it later.'
        }
        footer={
          <>
            <Button variant="secondary" onClick={closeCreate} disabled={creating}>
              Cancel
            </Button>
            <Button type="submit" form="new-project-form" loading={creating} disabled={!canSubmitImport}>
              {source === 'git' ? 'Import repository' : 'Create project'}
            </Button>
          </>
        }
      >
        <form id="new-project-form" className="prj-form" onSubmit={handleCreate} noValidate>
          {formError && (
            <Alert tone="danger" title="Could not create the project">
              {formError}
            </Alert>
          )}

          <div role="group" aria-label="Project source" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button
              type="button"
              size="sm"
              variant={source === 'empty' ? 'primary' : 'secondary'}
              disabled={creating || inspecting}
              onClick={() => {
                setSource('empty');
                setPreview(null);
                setGitError(null);
              }}
            >
              Empty project
            </Button>
            <Button
              type="button"
              size="sm"
              variant={source === 'git' ? 'primary' : 'secondary'}
              iconLeft={<GitBranch size={14} aria-hidden="true" />}
              disabled={creating || inspecting}
              onClick={() => {
                setSource('git');
                setGitError(null);
              }}
            >
              Import from Git
            </Button>
          </div>

          <Input
            label="Project name"
            placeholder="For example: study-planner"
            value={name}
            autoFocus
            maxLength={48}
            onChange={(event) => {
              setName(event.target.value);
              if (errors.name) setErrors((prev) => ({ ...prev, name: '' }));
            }}
            error={errors.name || undefined}
          />
          <Textarea
            label="Description"
            optional
            rows={3}
            placeholder="What is this project for?"
            value={description}
            maxLength={240}
            onChange={(event) => {
              setDescription(event.target.value);
              if (errors.description) setErrors((prev) => ({ ...prev, description: '' }));
            }}
            error={errors.description || undefined}
            hint={`${description.trim().length}/240 characters. You can edit this later.`}
          />

          {source === 'git' && (
            <div className="prj-form">
              {gitError && (
                <Alert tone="danger" title="Repository import">
                  {gitError}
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
                  if (gitError) setGitError(null);
                }}
                hint="Use a public https, ssh or git@ URL. Do not include a password or token."
              />
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  loading={inspecting}
                  disabled={!remoteUrl.trim() || creating}
                  onClick={() => void handleInspect()}
                >
                  Check repository
                </Button>
              </div>

              {preview && (
                <Alert
                  tone={preview.isEmpty ? 'warn' : 'info'}
                  title={preview.isEmpty ? 'The repository is empty' : 'Repository is ready to import'}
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
                      {preview.branches.length} {preview.branches.length === 1 ? 'branch' : 'branches'} ·{' '}
                      {preview.commitCount} {preview.commitCount === 1 ? 'commit' : 'commits'} ·{' '}
                      {preview.fileCount} {preview.fileCount === 1 ? 'file' : 'files'}
                    </span>
                    {preview.isEmpty ? (
                      <span>No files will be imported. The empty repository and connection are saved.</span>
                    ) : (
                      <span>
                        Files from the default branch are copied into the new project. Full commit
                        history and branches are kept in Tandem repository storage.
                      </span>
                    )}
                    {preview.files.some((file) => file.path === 'README.md') && (
                      <span>The project starter README.md is replaced by the repository README.md.</span>
                    )}
                  </div>
                </Alert>
              )}
            </div>
          )}
        </form>
      </Modal>

      <Modal
        open={toDelete !== null}
        onClose={() => (deleting ? undefined : setToDelete(null))}
        title={`Delete ${toDelete?.name ?? 'project'}?`}
        description="This removes the project and its files for everyone. You cannot undo it."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setToDelete(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="danger" loading={deleting} onClick={confirmDelete}>
              Delete project
            </Button>
          </>
        }
      >
        {deleteError && (
          <Alert tone="danger" title="Could not delete the project">
            {deleteError}
          </Alert>
        )}
      </Modal>
    </div>
  );
}
