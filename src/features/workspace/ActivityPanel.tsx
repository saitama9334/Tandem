import { useCallback, useEffect, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import type { Project, ProjectActivityEvent } from '@/types/models';
import { activityService } from '@/services';
import { supabase } from '@/lib/supabase';
import { Avatar, Button, EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { formatRelativeDate } from '@/lib/format';

interface ActivityPanelProps {
  project: Project;
}

const PAGE_SIZE = 20;

function describeEvent(event: ProjectActivityEvent): string {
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
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [events, setEvents] = useState<ProjectActivityEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async (nextOffset: number, append: boolean) => {
    if (append) setLoadingMore(true);
    else setStatus('loading');
    setError(null);
    const result = await activityService.list(project.id, { limit: PAGE_SIZE, offset: nextOffset });
    if (result.ok) {
      setEvents((prev) => (append ? [...prev, ...result.data.events] : result.data.events));
      setHasMore(result.data.hasMore);
      setOffset(nextOffset + result.data.events.length);
      setStatus('ready');
    } else {
      setError(result.error.message);
      setStatus('error');
    }
    setLoadingMore(false);
  }, [project.id]);

  useEffect(() => {
    setEvents([]);
    setOffset(0);
    setHasMore(false);
    void load(0, false);
  }, [load]);

  useEffect(() => {
    if (!supabase) return;
    const channel = supabase
      .channel(`project-activity:${project.id}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'project_activity', filter: `project_id=eq.${project.id}` },
        () => {
          void load(0, false);
        },
      )
      .subscribe();

    return () => {
      void channel.unsubscribe();
    };
  }, [project.id, load]);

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
        onRetry={() => void load(0, false)}
      />
    );
  }

  if (events.length === 0) {
    return (
      <EmptyState
        compact
        icon={<Activity size={18} />}
        title="No activity yet"
        description="Actions in this project will appear here for all members."
      />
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
        <Button
          size="sm"
          variant="ghost"
          iconLeft={<RefreshCw size={13} aria-hidden="true" />}
          onClick={() => void load(0, false)}
        >
          Refresh
        </Button>
      </div>

      {groups.map((group) => (
        <section key={group.label} className="activity__group" aria-label={group.label}>
          <h3 className="activity__group-label">{group.label}</h3>
          <ul className="activity__list">
            {group.items.map((event) => (
              <li key={event.id} className="activity__item">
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
          <Button size="sm" variant="secondary" loading={loadingMore} onClick={() => void load(offset, true)}>
            Load more
          </Button>
        </div>
      )}
    </div>
  );
}
