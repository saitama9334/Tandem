import type { ProjectTask, TaskStatus } from '@/types/models';

export type TasksView = 'my' | 'unassigned' | 'team' | 'recent';

export const VIEW_LABELS: Record<TasksView, string> = {
  my: 'My tasks',
  unassigned: 'Unassigned',
  team: 'Team tasks',
  recent: 'Recent',
};

/*
 * VIEW_SCOPED_STATUSES describes which task statuses each view is allowed to
 * show when the active status filter is "all". Recent is a Recently Completed
 * view, so it is scoped to completed tasks only. Other views are not status-scoped
 * by default, so they respect the filter only when the filter is narrower than "all".
 */
export const VIEW_SCOPED_STATUSES: Partial<Record<TasksView, TaskStatus[]>> = {
  recent: ['done'],
};

/*
 * isStatusFilterAllowedInView returns true when a selected status filter can
 * return results in a given view. This is used to distinguish "the view has no
 * tasks" from "the view has tasks, but the active status filter excludes them".
 */
export function isStatusFilterAllowedInView(
  view: TasksView,
  status: TaskStatus | 'all',
): boolean {
  if (status === 'all') {
    return true;
  }
  if (view === 'recent') {
    return status === 'done';
  }
  return true;
}

export interface TaskSelectionOptions {
  tasks: ProjectTask[];
  view: TasksView;
  status: TaskStatus | 'all';
  currentUserId?: string;
  recentLimit?: number;
}

export function selectTasks({
  tasks,
  view,
  status,
  currentUserId,
  recentLimit = 12,
}: TaskSelectionOptions): ProjectTask[] {
  let scoped = scopedByView(tasks, view, currentUserId);
  if (status !== 'all') {
    scoped = scoped.filter((task) => task.status === status);
  }
  if (view === 'recent') {
    scoped = scoped.slice(0, recentLimit);
  }
  return scoped;
}

export function scopedByView(
  tasks: ProjectTask[],
  view: TasksView,
  currentUserId?: string,
): ProjectTask[] {
  if (view === 'team') return tasks;
  if (view === 'my') {
    if (!currentUserId) return [];
    return tasks.filter((task) => task.assigneeId === currentUserId);
  }
  if (view === 'unassigned') {
    return tasks.filter((task) => task.assigneeId == null);
  }
  if (view === 'recent') {
    // Recently Completed: completed tasks only.
    const completed = tasks.filter((task) => task.status === 'done');
    const sorted = [...completed].sort((a, b) => {
      const aTime = Date.parse(a.updatedAt);
      const bTime = Date.parse(b.updatedAt);
      const aValid = Number.isNaN(aTime) ? 0 : aTime;
      const bValid = Number.isNaN(bTime) ? 0 : bTime;
      if (bValid !== aValid) return bValid - aValid;
      return b.id.localeCompare(a.id);
    });
    return sorted;
  }
  return tasks;
}

export function viewCounts(
  tasks: ProjectTask[],
  currentUserId?: string,
): Record<TasksView, number> {
  const assignedToMe = currentUserId
    ? tasks.filter((task) => task.assigneeId === currentUserId).length
    : 0;
  const unassigned = tasks.filter((task) => task.assigneeId == null).length;
  const recent = tasks.filter((task) => task.status === 'done').length;
  return {
    my: assignedToMe,
    unassigned,
    team: tasks.length,
    recent,
  };
}

export function isViewEmpty(visible: ProjectTask[]): boolean {
  return visible.length === 0;
}
