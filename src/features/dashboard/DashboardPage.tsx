import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  CircleDashed,
  Clock,
  FolderKanban,
  FolderPlus,
  Plus,
  UserRound,
} from 'lucide-react';
import { useAuth } from '@/features/auth/AuthProvider';
import { useProjects } from '@/features/projects/useProjects';
import { ProjectCard } from '@/features/projects/ProjectCard';
import { Badge, buttonClassName, EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { PageHeader } from '@/components/layout/PageHeader';
import { firstName } from '@/lib/format';

const roadmap = [
  'File version history and restore',
  'Live collaboration and presence',
  'Review and approval',
  'Run, terminal and preview',
  'Contextual AI help',
];

export function DashboardPage() {
  const { user } = useAuth();
  const { status, projects, error, reload } = useProjects();

  if (!user) return null;

  const workspaceName = user.onboarding.workspaceName || 'My workspace';
  const ownedProjects = projects.filter((project) => project.role === 'owner');
  const sharedCount = projects.filter((project) => project.role !== 'owner').length;

  const checklist = [
    {
      label: 'Create your first project',
      hint: 'Start with a personal project. No team needed.',
      done: ownedProjects.length > 0,
      to: '/app/projects?new=1',
      action: 'New project',
    },
    {
      label: 'Add a short bio to your profile',
      hint: 'Tell collaborators what you like to build.',
      done: user.bio.trim().length > 0,
      to: '/app/account',
      action: 'Edit profile',
    },
    {
      label: 'Review your workspace name',
      hint: 'Keep the default or pick a name that fits you.',
      done: workspaceName.trim().length > 0 && workspaceName !== 'My workspace',
      to: '/app/settings',
      action: 'Open settings',
    },
  ];
  const doneCount = checklist.filter((item) => item.done).length;

  return (
    <div className="dash">
      <PageHeader
        title={`Welcome back, ${firstName(user.name)}.`}
        description="Here is where your work stands today. Start a project, or pick up one you already have."
        actions={
          <Link to="/app/projects?new=1" className={buttonClassName('primary', 'md')}>
            <Plus size={16} aria-hidden="true" />
            New project
          </Link>
        }
      />

      {status === 'error' && (
        <ErrorState
          title="Projects could not be loaded"
          message={error ?? 'Try again in a moment.'}
          onRetry={() => void reload()}
        />
      )}

      {status !== 'error' && (
        <div className="dash__grid">
          <div className="dash__main">
            <section aria-labelledby="dash-recent">
              <div className="dash__section-head">
                <h2 id="dash-recent" className="dash__h2">
                  Continue building
                </h2>
                <Link to="/app/projects" className="dash__more">
                  All projects
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </div>

              {status === 'loading' ? (
                <div className="dash__skeletons" aria-hidden="true">
                  <Skeleton height={148} radius={14} />
                  <Skeleton height={148} radius={14} />
                </div>
              ) : projects.length === 0 ? (
                <EmptyState
                  icon={<FolderPlus size={20} />}
                  title="No projects yet"
                  description="Create your first personal project. It takes one step, and you can rename it later."
                  action={
                    <Link to="/app/projects?new=1" className={buttonClassName('primary', 'md')}>
                      <Plus size={16} aria-hidden="true" />
                      New project
                    </Link>
                  }
                  className="dash__empty"
                />
              ) : (
                <div className="dash__projects">
                  {projects.slice(0, 3).map((project) => (
                    <ProjectCard key={project.id} project={project} />
                  ))}
                </div>
              )}
            </section>

            <section aria-labelledby="dash-setup" className="dash__setup">
              <div className="dash__section-head">
                <h2 id="dash-setup" className="dash__h2">
                  Workspace setup
                </h2>
                <span className="dash__count">
                  {doneCount} of {checklist.length} done
                </span>
              </div>
              <div className="dash__meter" aria-hidden="true">
                <span style={{ width: `${(doneCount / checklist.length) * 100}%` }} />
              </div>
              <ul className="dash__checklist">
                {checklist.map((item) => (
                  <li key={item.label} className={item.done ? 'is-done' : undefined}>
                    <span className="dash__check-icon" aria-hidden="true">
                      {item.done ? <Check size={13} strokeWidth={2.6} /> : <CircleDashed size={15} />}
                    </span>
                    <div className="dash__check-text">
                      <p className="dash__check-label">
                        {item.label}
                        {item.done && <span className="visually-hidden"> (done)</span>}
                      </p>
                      <p className="dash__check-hint">{item.hint}</p>
                    </div>
                    <Link to={item.to} className="dash__check-link">
                      {item.done ? 'Open' : item.action}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <aside className="dash__side">
            <section className="dash__panel" aria-labelledby="dash-glance">
              <h2 id="dash-glance" className="dash__h2">
                At a glance
              </h2>
              <dl className="dash__stats">
                <div>
                  <dt>
                    <FolderKanban size={15} aria-hidden="true" />
                    Projects
                  </dt>
                  <dd>{status === 'loading' ? '–' : projects.length}</dd>
                </div>
                <div>
                  <dt>
                    <UserRound size={15} aria-hidden="true" />
                    Owned by you
                  </dt>
                  <dd>{status === 'loading' ? '–' : ownedProjects.length}</dd>
                </div>
                <div>
                  <dt>
                    <Clock size={15} aria-hidden="true" />
                    Shared with you
                  </dt>
                  <dd>{status === 'loading' ? '–' : sharedCount}</dd>
                </div>
              </dl>
              <p className="dash__panel-note">
                Shared projects come from invitations you accepted. Access is checked in the database for every
                request.
              </p>
            </section>

            <section className="dash__panel" aria-labelledby="dash-teams">
              <div className="dash__panel-head">
                <h2 id="dash-teams" className="dash__h2">
                  Teams
                </h2>
                <Badge tone="accent">Live</Badge>
              </div>
              <p className="dash__panel-note">
                A team is a shared home for projects. You do not need a team to start a project, and team
                membership does not give access to every project.
              </p>
              <Link to="/app/teams" className="dash__panel-link">
                Open teams
                <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </section>

            <section className="dash__panel" aria-labelledby="dash-roadmap">
              <div className="dash__panel-head">
                <h2 id="dash-roadmap" className="dash__h2">
                  Next on the roadmap
                </h2>
                <Badge tone="outline">Planned</Badge>
              </div>
              <ul className="dash__roadmap">
                {roadmap.map((item) => (
                  <li key={item}>
                    <CircleDashed size={14} aria-hidden="true" />
                    {item}
                  </li>
                ))}
              </ul>
              <p className="dash__panel-note">These tools are not part of this build yet.</p>
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}
