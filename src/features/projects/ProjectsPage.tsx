import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FolderPlus, Plus } from 'lucide-react';
import type { Project } from '@/types/models';
import { projectService } from '@/services';
import { Alert, Button, EmptyState, ErrorState, Input, Modal, Skeleton, Textarea } from '@/components/ui';
import { PageHeader } from '@/components/layout/PageHeader';
import { hasErrors, validateProject, type FieldErrors } from '@/lib/validation';
import { useProjects } from './useProjects';
import { ProjectCard } from './ProjectCard';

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

  const [toDelete, setToDelete] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Deep link from the dashboard: /app/projects?new=1 opens the create dialog.
  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setCreateOpen(true);
    }
  }, [searchParams]);

  function closeCreate() {
    setCreateOpen(false);
    setErrors({});
    setFormError(null);
    if (searchParams.get('new')) {
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
  }

  function openCreate() {
    setName('');
    setDescription('');
    setErrors({});
    setFormError(null);
    setCreateOpen(true);
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const nextErrors = validateProject({ name, description });
    setErrors(nextErrors);
    if (hasErrors(nextErrors)) return;

    setCreating(true);
    const result = await projectService.create({ name, description });
    setCreating(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    setCreateOpen(false);
    setName('');
    setDescription('');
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
        description="Give the project a name. You can change it later."
        footer={
          <>
            <Button variant="secondary" onClick={closeCreate} disabled={creating}>
              Cancel
            </Button>
            <Button type="submit" form="new-project-form" loading={creating}>
              Create project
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
