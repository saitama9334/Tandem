import { Activity, RefreshCw, Wifi, WifiOff } from 'lucide-react';
import type { Project, ProjectActivityEvent } from '@/types/models';
import { useProjectActivity } from './useProjectActivity';
import { Avatar, Button, EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { formatRelativeDate } from '@/lib/format';

interface ActivityPanelProps {
  project: Project;
}

function describeEvent(event: ProjectActivityEvent): string {
  // Imported type is already available through the hook's event type.
  const actor = event.actorName || 'Someone';
  const metadata = event.metadata ?? {};
  const path = typeof metadata.path === 'string' ? metadata.path : null;
  const oldPath = typeof metadata.old_path === 'string' ? metadata.old_path : null;
  const newPath = typeof metadata.new_path === 'string' ? metadata.new_path : null;
  const title = typeof metadata.title === 'string' ? metadata.title : null;
  const name = typeof metadata.name === 'string' ? metadata.name : null;
  const role = typeof metadata.role === 'string' ? metadata.role : null;
  const memberName = typeof metadata.name === 'string' && event.eventType === 'member_removed' ? metadata.name : null;

  switch (event.eventType) {
    case 'project_created':
      return `${actor} created the project${name ? ` “${name}”` : ''}.`;
    case 'member_joined':
      return `${actor} joined the project${role ? ` as ${role}` : ''}.`;
    case 'member_removed':
      return `${actor} removed ${memberName ?? 'a member'}${role ? ` (${role})` : ''}.`;
    case 'file_created':
      return `${actor} created ${path ?? 'a file'}.`;
    case 'file_renamed':
      return `${actor} renamed ${oldPath ?? 'a file'} to ${newPath ?? 'a new path'}.`;
    case 'file_deleted':
      return `${actor} deleted ${path ?? 'a file'}.`;
    case 'file_saved':
      return `${actor} saved ${path ?? 'a file'}.`;
    case 'folder_created':
      return `${actor} created folder ${path ?? ''}.`.trim();
    case 'folder_renamed':
      return `${actor} renamed folder ${oldPath ?? ''} to ${newPath ?? ''}.`.trim();
    case 'folder_deleted':
      return `${actor} deleted folder ${path ?? ''}.`.trim();
    case 'task_created':
      return `${actor} created task ${title ? `“${title}”` : ''}.`.replace(/\s+\./, '.');
    case 'task_updated':
      return `${actor} updated task ${title ? `“${title}”` : ''}.`.replace(/\s+\./, '.');
    case 'task_completed':
      return `${actor} completed task ${title ? `“${title}”` : ''}.`.replace(/\s+\./, '.');
    case 'task_deleted':
      return `${actor} deleted task ${title ? `“${title}”` : ''}.`.replace(/\s+\./, '.');
    default:
      return `${actor} made a change.`;
  }
}

function dayLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((today.getTime() - target.getTime()) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function ActivityPanel({ project }: ActivityPanelProps) {
  const {
    events,
    status,
    error,
    hasMore,
    loadingMore,
    connectionStatus,
    newEventIds,
    loadMore,
    reload,
  } = useProjectActivity(project.id);

  if (status === 'loading') {
    return (
      <div className="activity" aria-busy="true">
        <Skeleton height={48} radius={10} />
        <div style={{ height: 8 }} />
        <Skeleton height={48} radius={10} />
        <div style={{ height: 8 }} />
        <Skeleton height={48} radius={10} />
      </div>
    );
  }

  if (status === 'error') {
    return (
      <ErrorState
        title="Activity could not be loaded"
        message={error ?? 'Try again in a moment.'}
        onRetry={() => void reload()}
      />
    );
  }

  if (events.length === 0) {
    return (
      <div className="activity">
        <div className="activity__head">
          <h2 className="activity__title">Activity</h2>
          <span
            className={`activity__live activity__live--${connectionStatus === 'live' ? 'live' : 'reconnecting'}`}
            aria-label={connectionStatus === 'live' ? 'Live activity connected' : 'Activity reconnecting'}
          >
            {connectionStatus === 'live' ? <Wifi size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />}
            {connectionStatus === 'live' ? 'Live' : 'Reconnecting'}
          </span>
        </div>
        <EmptyState
          compact
          icon={<Activity size={18} />}
          title="No activity yet"
          description="Actions in this project will appear here for all members."
        />
      </div>
    );
  }

  // Group events by day.
  const groups: Array<{ label: string; items: ProjectActivityEvent[] }> = [];
  for (const event of events) {
    const label = dayLabel(event.createdAt);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(event);
    else groups.push({ label, items: [event] });
  }

  return (
    <div className="activity">
      <div className="activity__head">
        <h2 className="activity__title">Activity</h2>
        <div className="activity__head-actions">
          <span
            className={`activity__live activity__live--${connectionStatus === 'live' ? 'live' : 'reconnecting'}`}
            aria-label={connectionStatus === 'live' ? 'Live activity connected' : 'Activity reconnecting'}
          >
            {connectionStatus === 'live' ? <Wifi size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />}
            {connectionStatus === 'live' ? 'Live' : 'Reconnecting'}
          </span>
          <Button
            size="sm"
            variant="ghost"
            iconLeft={<RefreshCw size={13} aria-hidden="true" />}
            onClick={() => void reload()}
          >
            Refresh
          </Button>
        </div>
      </div>

      {groups.map((group) => (
        <section key={group.label} className="activity__group" aria-label={group.label}>
          <h3 className="activity__group-label">{group.label}</h3>
          <ul className="activity__list">
            {group.items.map((event) => (
              <li
                key={event.id}
                className={`activity__item${newEventIds.has(event.id) ? ' activity__item--new' : ''}`}
              >
                <Avatar name={event.actorName} size="sm" />
                <div className="activity__text">
                  <p className="activity__desc">{describeEvent(event)}</p>
                  <time className="activity__time" dateTime={event.createdAt} title={new Date(event.createdAt).toLocaleString()}>
                    {formatRelativeDate(event.createdAt)}
                  </time>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {hasMore && (
        <div className="activity__more">
          <Button size="sm" variant="secondary" loading={loadingMore} onClick={() => void loadMore()}>
            Load more
          </Button>
        </div>
      )}
    </div>
  );
}