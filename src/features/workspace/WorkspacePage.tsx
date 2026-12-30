import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckSquare,
  Eye,
  FileText,
  FolderOpen,
  GitPullRequest,
  Lock,
  Play,
  Sparkles,
  SquareTerminal,
  Users,
  UsersRound,
  PencilLine,
} from 'lucide-react';
import type { MembershipRole, Project, Team } from '@/types/models';
import { projectService, teamService } from '@/services';
import { useAuth } from '@/features/auth/AuthProvider';
import { Alert, Avatar, Badge, Button, EmptyState, ErrorState, Input, Modal, Select, Skeleton, Textarea, buttonClassName } from '@/components/ui';
import { PageHeader } from '@/components/layout/PageHeader';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { hasErrors, validateProject, type FieldErrors } from '@/lib/validation';
import { TasksPanel } from './TasksPanel';

type TabId = 'files' | 'preview' | 'tasks' | 'review';

const tabs: Array<{ id: TabId; label: string; planned?: boolean }> = [
  { id: 'files', label: 'Files' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'preview', label: 'Preview', planned: true },
  { id: 'review', label: 'Review', planned: true },
];

const plannedPanels: Record<Exclude<TabId, 'files' | 'tasks'>, { icon: typeof Eye; title: string; text: string }> = {
  preview: {
    icon: Eye,
    title: 'Preview is planned',
    text: 'A live preview of the running project arrives with safe code execution in a later phase. Nothing runs in this build.',
  },
  review: {
    icon: GitPullRequest,
    title: 'Review is planned',
    text: 'Change proposals, discussion and approval come after version history. This build does not track changes yet.',
  },
};

const plannedTools = [
  { label: 'File editor', icon: PencilLine },
  { label: 'Terminal', icon: SquareTerminal },
  { label: 'Run & preview', icon: Play },
  { label: 'Collaboration', icon: Users },
  { label: 'Review & approval', icon: CheckSquare },
  { label: 'AI help', icon: Sparkles },
];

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

  const [tab, setTab] = useState<TabId>('files');
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);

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
    projectService.get(projectId).then((result) => {
      if (!active) return;
      if (!result.ok) {
        setError(result.error.message);
        setStatus('error');
        return;
      }
      setProject(result.data);
      setSelectedFileId(result.data?.files[0]?.id ?? null);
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

  const canManage = project.role === 'owner' || project.role === 'admin';
  const isProjectOwner = project.role === 'owner';
  const selectedFile = project.files.find((file) => file.id === selectedFileId) ?? project.files[0] ?? null;
  const lines = selectedFile ? selectedFile.content.replace(/\n$/, '').split('\n') : [];
  const planned = tab === 'files' || tab === 'tasks' ? null : plannedPanels[tab];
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
          canManage || isProjectOwner ? (
            <>
              {isProjectOwner && (
                <Button variant="secondary" iconLeft={<UsersRound size={15} aria-hidden="true" />} onClick={() => void openTeam()}>
                  Team
                </Button>
              )}
              {canManage && (
                <Button variant="secondary" iconLeft={<PencilLine size={15} aria-hidden="true" />} onClick={openEdit}>
                  Edit details
                </Button>
              )}
            </>
          ) : undefined
        }
        meta={
          <>
            <Badge tone={project.members.length > 1 ? 'accent' : 'outline'}>
              {project.members.length > 1 ? 'Shared project' : 'Personal project'}
            </Badge>
            {project.teamName && <Badge tone="info">Team: {project.teamName}</Badge>}
            <Badge tone="neutral">Your role: {roleLabels[project.role]}</Badge>
            <Badge tone="neutral">Read-only preview</Badge>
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
        {tab === 'files' && (
          <div className="ws__files">
            <div className="ws__tree">
              <div className="ws__tree-head">
                <span>Files</span>
                <span className="ws__tree-count">{project.files.length}</span>
              </div>
              {project.files.length === 0 ? (
                <p className="ws__tree-empty">This project has no files.</p>
              ) : (
                <ul className="ws__tree-list">
                  {project.files.map((file) => (
                    <li key={file.id}>
                      <button
                        type="button"
                        className={cn('ws__file-btn', selectedFile?.id === file.id && 'is-active')}
                        onClick={() => setSelectedFileId(file.id)}
                        aria-current={selectedFile?.id === file.id ? 'true' : undefined}
                      >
                        <FileText size={15} aria-hidden="true" />
                        <span className="ws__file-path">{file.path}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}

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

            <div className="ws__viewer">
              {selectedFile ? (
                <>
                  <div className="ws__viewer-head">
                    <span className="ws__viewer-path mono">{selectedFile.path}</span>
                    <span className="ws__viewer-tags">
                      <Badge tone="outline">{selectedFile.language}</Badge>
                      <Badge tone="neutral">
                        <Lock size={11} aria-hidden="true" />
                        Read-only
                      </Badge>
                    </span>
                  </div>
                  <div className="ws__code mono" tabIndex={0} aria-label={`Contents of ${selectedFile.path}`}>
                    {lines.map((line, index) => (
                      <div className="ws__line" key={index}>
                        <span className="ws__ln" aria-hidden="true">
                          {index + 1}
                        </span>
                        <span className="ws__lc">{line === '' ? ' ' : line}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <EmptyState
                  compact
                  icon={<FileText size={18} />}
                  title="No file selected"
                  description="This project has no files yet. The file editor arrives in a later phase."
                />
              )}
            </div>

            <aside className="ws__side" aria-label="Workspace tools and team">
              <div className="ws__side-block">
                <h2 className="ws__side-title">Tools</h2>
                <ul className="ws__tools">
                  {plannedTools.map((tool) => (
                    <li key={tool.label}>
                      <tool.icon size={15} aria-hidden="true" />
                      <span>{tool.label}</span>
                      <Badge tone="outline">Planned</Badge>
                    </li>
                  ))}
                </ul>
                <p className="ws__side-note">
                  The read-only file viewer and project tasks are active in this build. Every other tool is listed
                  so you can see where it will live.
                </p>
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
          </div>
        )}

        {tab === 'tasks' && <TasksPanel project={project} canEdit={project.role !== 'viewer'} />}

        {tab !== 'files' && tab !== 'tasks' && planned && PlannedIcon && (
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
        <span>{project.files.length} {project.files.length === 1 ? 'file' : 'files'}</span>
        <span aria-hidden="true">·</span>
        <span>Read-only file viewer</span>
        <span className="ws__statusbar-spacer" />
        <span>Editing and saving are not available in this phase</span>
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
    </div>
  );
}
