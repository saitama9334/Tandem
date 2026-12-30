import type { ProjectTask, TaskStatus } from '@/types/models';

export type TasksView = 'my' | 'unassigned' | 'team' | 'recent';

export const VIEW_LABELS: Record<TasksView, string> = {
  my: 'My tasks',
  unassigned: 'Unassigned',
  team: 'Team tasks',
  recent: 'Recent',
};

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

function scopedByView(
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
    const sorted = [...tasks].sort((a, b) => {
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
  return {
    my: assignedToMe,
    unassigned,
    team: tasks.length,
    recent: tasks.length,
  };
}

export function isViewEmpty(visible: ProjectTask[]): boolean {
  return visible.length === 0;
}
