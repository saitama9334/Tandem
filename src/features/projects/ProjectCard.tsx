import { Link } from 'react-router-dom';
import { ArrowUpRight, FileText, Trash2 } from 'lucide-react';
import type { MembershipRole, Project } from '@/types/models';
import { Badge } from '@/components/ui';
import { formatRelativeDate } from '@/lib/format';

interface ProjectCardProps {
  project: Project;
  onDelete?: (project: Project) => void;
}

const roleLabels: Record<MembershipRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  viewer: 'Viewer',
};

export function ProjectCard({ project, onDelete }: ProjectCardProps) {
  const fileCount = project.files.length;
  const shared = project.members.length > 1;

  return (
    <article className="prj-card">
      <div className="prj-card__head">
        <div className="prj-card__title-wrap">
          <h3 className="prj-card__title">
            <Link to={`/app/projects/${project.id}`} className="prj-card__link">
              {project.name}
            </Link>
          </h3>
          {shared ? <Badge tone="accent">Shared</Badge> : <Badge tone="outline">Personal</Badge>}
          {project.role !== 'owner' && <Badge tone="neutral">{roleLabels[project.role]}</Badge>}
        </div>
        {onDelete && (
          <button
            type="button"
            className="ui-icon-btn ui-icon-btn--sm ui-icon-btn--danger"
            aria-label={`Delete ${project.name}`}
            title="Delete project"
            onClick={() => onDelete(project)}
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>

      <p className="prj-card__desc">{project.description || 'No description yet.'}</p>

      <div className="prj-card__foot">
        <span className="prj-card__meta">
          <FileText size={14} aria-hidden="true" />
          {fileCount} {fileCount === 1 ? 'file' : 'files'}
          <span aria-hidden="true">·</span>
          {project.members.length} {project.members.length === 1 ? 'member' : 'members'}
          <span aria-hidden="true">·</span>
          Updated {formatRelativeDate(project.updatedAt)}
        </span>
        <Link to={`/app/projects/${project.id}`} className="prj-card__open">
          Open workspace
          <ArrowUpRight size={15} aria-hidden="true" />
        </Link>
      </div>
    </article>
  );
}
