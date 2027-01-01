import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Eye, FolderOpen, GitBranch, PencilLine, UsersRound, Users } from 'lucide-react';
import type { MembershipRole, Project, Team } from '@/types/models';
import { projectService, teamService } from '@/services';
import { useAuth } from '@/features/auth/AuthProvider';
import { useProjectPresence } from './useProjectPresence';
import { PresenceBar } from './PresenceBar';
import { ActivityPanel } from './ActivityPanel';
import { Alert, Badge, Button, EmptyState, ErrorState, Input, Modal, Select, Skeleton, Textarea, buttonClassName } from '@/components/ui';
import { PageHeader } from '@/components/layout/PageHeader';
import { cn } from '@/lib/cn';
import { hasErrors, validateProject, type FieldErrors } from '@/lib/validation';
import { FilesPanel } from './FilesPanel';
import { ExecutionPanel } from './ExecutionPanel';
import { VersionHistoryPanel } from './VersionHistoryPanel';
import { ContributionsPanel } from './ContributionsPanel';
import { RepositoryConnectionModal } from './RepositoryConnectionModal';
import { MemberManagementModal } from './MemberManagementModal';
import { TasksPanel } from './TasksPanel';

type TabId = 'files' | 'preview' | 'tasks' | 'review' | 'activity' | 'history';

const tabs: Array<{ id: TabId; label: string; planned?: boolean }> = [
  { id: 'files', label: 'Files' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'activity', label: 'Activity' },
  { id: 'history', label: 'History' },
  { id: 'preview', label: 'Preview' },
  { id: 'review', label: 'Review' },
];

const plannedPanels: Record<Exclude<TabId, 'files' | 'tasks' | 'activity' | 'history' | 'review'>, { icon: typeof Eye; title: string; text: string }> = {
  preview: {
    icon: Eye,
    title: 'Preview is planned',
    text: 'A live preview of the running project arrives with safe code execution in a later phase. Nothing runs in this build.',
  },
};

const roleLabels: Record<MembershipRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  viewer: 'Viewer',
};


export function WorkspacePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { user } = useAuth();

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const presence = useProjectPresence(project?.id ?? null, user?.id ?? null);

  const [tab, setTab] = useState<TabId>('files');

  const [membersOpen, setMembersOpen] = useState(false);
  const [repositoryOpen, setRepositoryOpen] = useState(false);
  const [filesRefreshKey, setFilesRefreshKey] = useState(0);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editErrors, setEditErrors] = useState<FieldErrors>({});
  const [editFormError, setEditFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [teamOpen, setTeamOpen] = useState(false);
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [teamLoadError, setTeamLoadError] = useState<string | null>(null);
  const [teamChoice, setTeamChoice] = useState<string>('');
  const [teamError, setTeamError] = useState<string | null>(null);
  const [teamSaving, setTeamSaving] = useState(false);

  useEffect(() => {
    let active = true;
    if (!projectId) return;

    setStatus('loading');
    setError(null);
    setProject(null);
    projectService.get(projectId).then((result) => {
      if (!active) return;
      if (!result.ok) {
        setError(result.error.message);
        setStatus('error');
        return;
      }
      setProject(result.data);
      setStatus('ready');
    });

    return () => {
      active = false;
    };
  }, [projectId, reloadKey]);

  if (status === 'loading') {
    return (
      <div>
        <Skeleton height={28} width={220} />
        <div style={{ height: 12 }} />
        <Skeleton height={16} width={420} />
        <div style={{ height: 24 }} />
        <Skeleton height={460} radius={14} />
      </div>
    );
  }

  if (status === 'error') {
    return (
      <ErrorState
        title="The project could not be loaded"
        message={error ?? 'Try again in a moment.'}
        onRetry={() => setReloadKey((key) => key + 1)}
      />
    );
  }

  if (!project) {
    return (
      <EmptyState
        icon={<FolderOpen size={20} />}
        title="Project not found"
        description="This project does not exist, or you do not have access to it. Check the address or ask the project owner for an invitation."
        action={
          <Link to="/app/projects" className={buttonClassName('primary', 'md')}>
            Back to projects
          </Link>
        }
      />
    );
  }

  function openEdit() {
    if (!project) return;
    setEditName(project.name);
    setEditDescription(project.description);
    setEditErrors({});
    setEditFormError(null);
    setEditOpen(true);
  }

  async function handleEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!project) return;
    setEditFormError(null);
    const nextErrors = validateProject({ name: editName, description: editDescription });
    setEditErrors(nextErrors);
    if (hasErrors(nextErrors)) return;

    setSaving(true);
    const result = await projectService.update(project.id, { name: editName, description: editDescription });
    setSaving(false);
    if (!result.ok) {
      setEditFormError(result.error.message);
      return;
    }
    setProject(result.data);
    setEditOpen(false);
  }

  async function openTeam() {
    if (!project) return;
    setTeamChoice(project.teamId ?? '');
    setTeamError(null);
    setTeamLoadError(null);
    setTeamOpen(true);
    setTeams(null);
    const result = await teamService.list();
    if (result.ok) {
      setTeams(result.data);
    } else {
      setTeams([]);
      setTeamLoadError(result.error.message);
    }
  }

  async function handleSaveTeam(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!project) return;
    setTeamError(null);
    setTeamSaving(true);
    const result = await projectService.setTeam(project.id, teamChoice || null);
    setTeamSaving(false);
    if (!result.ok) {
      setTeamError(result.error.message);
      return;
    }
    setProject(result.data);
    setTeamOpen(false);
  }

  async function handleRepositoryConnected() {
    if (!project) return;
    const result = await projectService.get(project.id);
    if (result.ok && result.data) {
      setProject(result.data);
      setFilesRefreshKey((key) => key + 1);
    }
  }

  const canManage = project.role === 'owner' || project.role === 'admin';
  const isProjectOwner = project.role === 'owner';
  const planned = tab === 'files' || tab === 'tasks' || tab === 'activity' || tab === 'history' || tab === 'review' ? null : plannedPanels[tab as 'preview'];
  const PlannedIcon = planned?.icon;

  return (
    <div className="ws">
      <Link to="/app/projects" className="ws__back">
        <ArrowLeft size={15} aria-hidden="true" />
        Projects
      </Link>

      <PageHeader
        title={project.name}
        description={project.description || 'No description yet.'}
        actions={
          <>
            <Button
              variant="secondary"
              iconLeft={<GitBranch size={15} aria-hidden="true" />}
              onClick={() => setRepositoryOpen(true)}
            >
              Repository
            </Button>
            {isProjectOwner && (
              <Button variant="secondary" iconLeft={<UsersRound size={15} aria-hidden="true" />} onClick={() => void openTeam()}>
                Team
              </Button>
            )}
            {canManage && (
              <>
                <Button
                  variant="secondary"
                  iconLeft={<Users size={15} aria-hidden="true" />}
                  onClick={() => setMembersOpen(true)}
                >
                  Members
                </Button>
                <Button variant="secondary" iconLeft={<PencilLine size={15} aria-hidden="true" />} onClick={openEdit}>
                  Edit details
                </Button>
              </>
            )}
          </>
        }
        meta={
          <>
            <Badge tone={project.members.length > 1 ? 'accent' : 'outline'}>
              {project.members.length > 1 ? 'Shared project' : 'Personal project'}
            </Badge>
            {project.teamName && <Badge tone="info">Team: {project.teamName}</Badge>}
            <Badge tone="neutral">Your role: {roleLabels[project.role]}</Badge>
            {project.role === 'viewer' && <Badge tone="neutral">Read-only access</Badge>}
          </>
        }
      />

      <div className="ws__tabs" role="tablist" aria-label="Workspace sections">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`ws-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls="ws-panel"
            className={cn('ws__tab', tab === item.id && 'is-active')}
            onClick={() => setTab(item.id)}
          >
            {item.label}
            {item.planned && (
              <span className="ws__tab-flag" title="Planned for a later phase">
                Planned
              </span>
            )}
          </button>
        ))}
      </div>

      <section
        className="ws__panel"
        id="ws-panel"
        role="tabpanel"
        aria-labelledby={`ws-tab-${tab}`}
        tabIndex={0}
      >
        {/* The files panel stays mounted so open tabs and unsaved edits survive a tab switch. */}
        <div hidden={tab !== 'files'}>
          <FilesPanel
            key={`${project.id}:${filesRefreshKey}`}
            project={project}
            user={user}
            onFilesChanged={(files, folders) =>
              setProject((prev) => (prev ? { ...prev, files, folders } : prev))
            }
            onUnsavedChanges={setHasUnsavedChanges}
          />
        </div>

        {tab === 'tasks' && <TasksPanel project={project} canEdit={project.role !== 'viewer'} currentUserId={user?.id} />}

        {tab === 'activity' && <ActivityPanel project={project} />}

        {tab === 'history' && <VersionHistoryPanel project={project} canEdit={project.role !== 'viewer'} />}

        {tab === 'review' && <ContributionsPanel project={project} canEdit={project.role !== 'viewer'} currentUserId={user?.id ?? null} />}

        {tab === 'preview' && (
          <ExecutionPanel project={project} files={project.files.map((f) => ({ path: f.path, content: f.content }))} />
        )}

        {tab !== 'files' && tab !== 'tasks' && tab !== 'activity' && tab !== 'history' && tab !== 'preview' && planned && PlannedIcon && (
          <EmptyState
            icon={<PlannedIcon size={20} />}
            title={planned.title}
            description={planned.text}
            action={
              <button type="button" className={buttonClassName('secondary', 'md')} onClick={() => setTab('files')}>
                Back to files
              </button>
            }
          />
        )}
      </section>

      <footer className="ws__statusbar">
        <span>
          {project.files.length} {project.files.length === 1 ? 'file' : 'files'}
        </span>
        <span aria-hidden="true">·</span>
        <span>
          {project.folders.length} {project.folders.length === 1 ? 'folder' : 'folders'}
        </span>
        <PresenceBar
          users={presence.users}
          status={presence.status}
          error={presence.error}
          currentUserId={user?.id ?? null}
          onRetry={() => void presence.reload()}
        />
        <span className="ws__statusbar-spacer" />
        <span>{project.role === 'viewer' ? 'Read-only access' : project.role === 'admin' ? 'Admin access' : 'Changes save to the project'}</span>
      </footer>

      {isProjectOwner && (
        <Modal
          open={teamOpen}
          onClose={() => (teamSaving ? undefined : setTeamOpen(false))}
          title="Team for this project"
          description="Put this project in one of your teams, or keep it personal."
          footer={
            <>
              <Button variant="secondary" onClick={() => setTeamOpen(false)} disabled={teamSaving}>
                Cancel
              </Button>
              <Button type="submit" form="project-team-form" loading={teamSaving} disabled={teams === null}>
                Save
              </Button>
            </>
          }
        >
          <form id="project-team-form" className="prj-form" onSubmit={handleSaveTeam} noValidate>
            {teamError && (
              <Alert tone="danger" title="Could not change the team">
                {teamError}
              </Alert>
            )}
            {teamLoadError && (
              <Alert tone="danger" title="Teams could not be loaded">
                {teamLoadError}
              </Alert>
            )}
            {teams === null && !teamLoadError && <Skeleton height={44} radius={10} />}
            {teams !== null && !teamLoadError && (
              <Select
                label="Team"
                value={teamChoice}
                onChange={(event) => setTeamChoice(event.target.value)}
                disabled={teamSaving}
              >
                <option value="">Personal project (no team)</option>
                {teams.map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.name}
                  </option>
                ))}
              </Select>
            )}
            <Alert tone="info" title="What changes and what stays">
              You stay the project owner. Files, members and dates stay the same. Team members do not get access
              to this project. You invite people to the project separately, and you can move it out of the team
              at any time.
            </Alert>
          </form>
        </Modal>
      )}

      <Modal
        open={editOpen}
        onClose={() => (saving ? undefined : setEditOpen(false))}
        title="Edit project details"
        description="Change the project name or description. These show on your project list."
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" form="edit-project-form" loading={saving}>
              Save changes
            </Button>
          </>
        }
      >
        <form id="edit-project-form" className="prj-form" onSubmit={handleEdit} noValidate>
          {editFormError && (
            <Alert tone="danger" title="Could not save the project">
              {editFormError}
            </Alert>
          )}
          <Input
            label="Project name"
            value={editName}
            autoFocus
            maxLength={48}
            onChange={(event) => {
              setEditName(event.target.value);
              if (editErrors.name) setEditErrors((prev) => ({ ...prev, name: '' }));
            }}
            error={editErrors.name || undefined}
          />
          <Textarea
            label="Description"
            optional
            rows={3}
            value={editDescription}
            maxLength={240}
            onChange={(event) => {
              setEditDescription(event.target.value);
              if (editErrors.description) setEditErrors((prev) => ({ ...prev, description: '' }));
            }}
            error={editErrors.description || undefined}
            hint={`${editDescription.trim().length}/240 characters.`}
          />
        </form>
      </Modal>

      <MemberManagementModal
        open={membersOpen}
        projectId={project.id}
        projectName={project.name}
        myRole={project.role}
        onClose={() => setMembersOpen(false)}
        onChanged={() => setReloadKey((key) => key + 1)}
      />

      <RepositoryConnectionModal
        open={repositoryOpen}
        projectId={project.id}
        canManage={canManage}
        canEdit={project.role !== 'viewer'}
        hasUnsavedChanges={hasUnsavedChanges}
        onClose={() => setRepositoryOpen(false)}
        onConnected={() => void handleRepositoryConnected()}
        onWorkspaceChanged={() => void handleRepositoryConnected()}
      />
    </div>
  );
}
