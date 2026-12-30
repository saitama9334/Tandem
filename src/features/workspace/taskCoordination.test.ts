import { describe, expect, it } from 'vitest';
import type { ProjectTask, TaskPriority, TaskStatus } from '@/types/models';
import {
  VIEW_LABELS,
  isStatusFilterAllowedInView,
  isViewEmpty,
  selectTasks,
  viewCounts,
} from './taskCoordination';

const NOW = '2026-01-15T10:00:00Z';

function task({
  id,
  status = 'todo',
  priority = 'medium' as TaskPriority,
  assigneeId = undefined as string | undefined,
  updatedAt = NOW,
  assigneeName = undefined as string | undefined,
}: {
  id: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  assigneeId?: string;
  updatedAt?: string;
  assigneeName?: string;
}): ProjectTask {
  return {
    id,
    projectId: 'project-1',
    title: `Task ${id}`,
    description: '',
    status,
    priority,
    assigneeId,
    assigneeName,
    createdByName: 'Creator',
    createdAt: NOW,
    updatedAt,
  };
}

function tasks(...items: Array<ReturnType<typeof task>>): ProjectTask[] {
  return items;
}

describe('taskCoordination', () => {
  it('labels each view', () => {
    expect(VIEW_LABELS.my).toBe('My tasks');
    expect(VIEW_LABELS.unassigned).toBe('Unassigned');
    expect(VIEW_LABELS.team).toBe('Team tasks');
    expect(VIEW_LABELS.recent).toBe('Recent');
  });

  describe('view scoping', () => {
    const all = tasks(
      task({ id: 'a', status: 'todo', assigneeId: 'u1' }),
      task({ id: 'b', status: 'in_progress', assigneeId: 'u1' }),
      task({ id: 'c', status: 'done', assigneeId: 'u2' }),
      task({ id: 'd', assigneeId: 'u1' }),
      task({ id: 'e' }),
      task({ id: 'f' }),
    );

    it('returns all tasks for the team view', () => {
      expect(selectTasks({ tasks: all, view: 'team', status: 'all' })).toHaveLength(6);
    });

    it('returns only tasks assigned to the current user for my tasks', () => {
      const mine = selectTasks({ tasks: all, view: 'my', status: 'all', currentUserId: 'u1' });
      expect(mine).toHaveLength(3);
      expect(mine.map((t) => t.id)).toEqual(['a', 'b', 'd']);
    });

    it('returns no tasks when the current user is missing for my tasks', () => {
      const mine = selectTasks({ tasks: all, view: 'my', status: 'all', currentUserId: undefined });
      expect(mine).toHaveLength(0);
    });

    it('returns only unassigned tasks for the unassigned view', () => {
      const open = selectTasks({ tasks: all, view: 'unassigned', status: 'all' });
      expect(open).toHaveLength(2);
      expect(open.map((t) => t.id)).toEqual(['e', 'f']);
    });

    it('returns only completed tasks for the recently completed view', () => {
      const recent = tasks(
        task({ id: 'done1', status: 'done' }),
        task({ id: 'done2', status: 'done' }),
        task({ id: 'todo1', status: 'todo' }),
        task({ id: 'in1', status: 'in_progress' }),
      );
      const ordered = selectTasks({ tasks: recent, view: 'recent', status: 'all' });
      expect(ordered.map((t) => t.id)).toEqual(['done2', 'done1']);
    });

    it('returns completed tasks ordered by most recently updated first for the recent view', () => {
      const recent = tasks(
        task({ id: 'old', status: 'done', updatedAt: '2026-01-10T00:00:00Z' }),
        task({ id: 'new', status: 'done', updatedAt: '2026-01-15T00:00:00Z' }),
        task({ id: 'mid', status: 'done', updatedAt: '2026-01-12T00:00:00Z' }),
      );
      const ordered = selectTasks({ tasks: recent, view: 'recent', status: 'all' });
      expect(ordered.map((t) => t.id)).toEqual(['new', 'mid', 'old']);
    });

    it('limits the recent view to the most recent completed tasks', () => {
      const many = tasks(
        task({ id: '1', status: 'done', updatedAt: '2026-01-01T00:00:00Z' }),
        task({ id: '2', status: 'done', updatedAt: '2026-01-02T00:00:00Z' }),
        task({ id: '3', status: 'done', updatedAt: '2026-01-03T00:00:00Z' }),
        task({ id: '4', status: 'done', updatedAt: '2026-01-04T00:00:00Z' }),
        task({ id: '5', status: 'done', updatedAt: '2026-01-05T00:00:00Z' }),
      );
      const capped = selectTasks({ tasks: many, view: 'recent', status: 'all', recentLimit: 3 });
      expect(capped).toHaveLength(3);
      expect(capped.map((t) => t.id)).toEqual(['5', '4', '3']);
    });

    it('breaks updatedAt ties by id in the recently completed view', () => {
      const tied = tasks(
        task({ id: 'aaa', status: 'done', updatedAt: NOW }),
        task({ id: 'zzz', status: 'done', updatedAt: NOW }),
        task({ id: 'non', status: 'todo', updatedAt: NOW }),
      );
      const ordered = selectTasks({ tasks: tied, view: 'recent', status: 'all' });
      expect(ordered.map((t) => t.id)).toEqual(['zzz', 'aaa']);
    });

    it('returns completed tasks limited to the configured recent limit', () => {
      const many = tasks(
        task({ id: '1', status: 'done', updatedAt: '2026-01-01T00:00:00Z' }),
        task({ id: '2', status: 'done', updatedAt: '2026-01-02T00:00:00Z' }),
        task({ id: '3', status: 'done', updatedAt: '2026-01-03T00:00:00Z' }),
        task({ id: '4', status: 'done', updatedAt: '2026-01-04T00:00:00Z' }),
        task({ id: '5', status: 'todo', updatedAt: '2026-01-05T00:00:00Z' }),
      );
      const capped = selectTasks({ tasks: many, view: 'recent', status: 'all', recentLimit: 2 });
      expect(capped).toHaveLength(2);
      expect(capped.map((t) => t.id)).toEqual(['4', '3']);
    });

    it('returns no completed tasks when none match in the recent view', () => {
      const recent = tasks(
        task({ id: 'a', status: 'todo' }),
        task({ id: 'b', status: 'in_progress' }),
      );
      const ordered = selectTasks({ tasks: recent, view: 'recent', status: 'all' });
      expect(ordered).toHaveLength(0);
    });

    describe('recent status filter behavior', () => {
      const completed = tasks(
        task({ id: 'old', status: 'done', updatedAt: '2026-01-01T00:00:00Z' }),
        task({ id: 'new', status: 'done', updatedAt: '2026-01-15T00:00:00Z' }),
      );

      it('returns only completed tasks when the status filter is done', () => {
        const recentDone = selectTasks({ tasks: completed, view: 'recent', status: 'done' });
        expect(recentDone).toHaveLength(2);
        expect(recentDone.map((t) => t.id)).toEqual(['new', 'old']);
      });

      it('returns no tasks when the status filter excludes completed tasks in the recent view', () => {
        const recentAll = selectTasks({ tasks: completed, view: 'recent', status: 'all' });
        expect(recentAll).toHaveLength(2);
        const recentTodo = selectTasks({ tasks: completed, view: 'recent', status: 'todo' });
        expect(recentTodo).toHaveLength(0);
      });

      it('returns an empty recent view when no tasks are completed', () => {
        const active = tasks(
          task({ id: 'a', status: 'todo' }),
          task({ id: 'b', status: 'in_progress' }),
        );
        expect(
          selectTasks({ tasks: active, view: 'recent', status: 'all' }),
        ).toHaveLength(0);
      });
    });
  });

  describe('status filtering on top of views', () => {
    const all = tasks(
      task({ id: 'a', status: 'todo', assigneeId: 'u1' }),
      task({ id: 'b', status: 'in_progress', assigneeId: 'u1' }),
      task({ id: 'c', status: 'done', assigneeId: 'u1' }),
    );

    it('keeps all statuses when the status filter is all', () => {
      expect(
        selectTasks({ tasks: all, view: 'my', status: 'all', currentUserId: 'u1' }),
      ).toHaveLength(3);
    });

    it('narrows my tasks by status', () => {
      expect(
        selectTasks({ tasks: all, view: 'my', status: 'done', currentUserId: 'u1' }),
      ).toHaveLength(1);
      expect(selectTasks({ tasks: all, view: 'my', status: 'done', currentUserId: 'u1' })[0].id).toBe('c');
    });

    it('narrows team tasks by status', () => {
      const teamDone = selectTasks({ tasks: all, view: 'team', status: 'done' });
      expect(teamDone).toHaveLength(1);
      expect(teamDone[0].id).toBe('c');
    });

    it('narrows the recent view by status', () => {
      const many = tasks(
        task({ id: 'old', status: 'todo', updatedAt: '2026-01-01T00:00:00Z' }),
        task({ id: 'new', status: 'done', updatedAt: '2026-01-15T00:00:00Z' }),
      );
      const recentDone = selectTasks({ tasks: many, view: 'recent', status: 'done', recentLimit: 10 });
      expect(recentDone).toHaveLength(1);
      expect(recentDone[0].id).toBe('new');
    });
  });

  describe('view counts', () => {
    const all = tasks(
      task({ id: 'a', assigneeId: 'u1' }),
      task({ id: 'b', assigneeId: 'u1' }),
      task({ id: 'c', assigneeId: 'u2' }),
      task({ id: 'd' }),
    );

    it('counts tasks in each view from real data', () => {
      const counts = viewCounts(all, 'u1');
      expect(counts).toEqual({
        my: 2,
        unassigned: 1,
        team: 4,
        recent: 0,
      });
    });

    it('counts recently completed tasks correctly', () => {
      const withDone = tasks(
        task({ id: 'a', assigneeId: 'u1', status: 'done' }),
        task({ id: 'b', assigneeId: 'u1', status: 'done' }),
        task({ id: 'c', assigneeId: 'u2' }),
        task({ id: 'u', status: 'done' }),
      );
      const counts = viewCounts(withDone, 'u1');
      expect(counts).toEqual({
        my: 2,
        unassigned: 1,
        team: 4,
        recent: 3,
      });
    });

    it('returns zero for my tasks when the current user is unknown', () => {
      expect(viewCounts(all, undefined).my).toBe(0);
    });

    it('returns zero for my tasks when the current user has no assignments', () => {
      expect(viewCounts(all, 'u3').my).toBe(0);
    });
  });

  describe('empty states', () => {
    it('reports an empty view when no tasks match', () => {
      const visible = selectTasks({
        tasks: tasks(task({ id: 'a', assigneeId: 'u2' })),
        view: 'my',
        status: 'all',
        currentUserId: 'u1',
      });
      expect(isViewEmpty(visible)).toBe(true);
    });

    it('reports a non-empty view when tasks match', () => {
      const visible = selectTasks({
        tasks: tasks(task({ id: 'a', assigneeId: 'u1' })),
        view: 'my',
        status: 'all',
        currentUserId: 'u1',
      });
      expect(isViewEmpty(visible)).toBe(false);
    });

    it('reports the unassigned view as empty when every task is assigned', () => {
      const visible = selectTasks({
        tasks: tasks(task({ id: 'a', assigneeId: 'u1' }), task({ id: 'b', assigneeId: 'u2' })),
        view: 'unassigned',
        status: 'all',
      });
      expect(isViewEmpty(visible)).toBe(true);
    });

    it('reports the recent view as empty when the project has no tasks', () => {
      const visible = selectTasks({ tasks: [], view: 'recent', status: 'all' });
      expect(isViewEmpty(visible)).toBe(true);
    });

    it('reports the recent view as empty when no tasks are completed', () => {
      const visible = selectTasks({
        tasks: tasks(
          task({ id: 'a', status: 'todo' }),
          task({ id: 'b', status: 'in_progress' }),
        ),
        view: 'recent',
        status: 'all',
      });
      expect(isViewEmpty(visible)).toBe(true);
    });
  });

  describe('status filter / view compatibility', () => {
    it('returns true for a done filter in the recently completed view', () => {
      expect(isStatusFilterAllowedInView('recent', 'done')).toBe(true);
    });

    it('returns false for a non-matching status filter in the recently completed view', () => {
      expect(isStatusFilterAllowedInView('recent', 'todo')).toBe(false);
      expect(isStatusFilterAllowedInView('recent', 'in_progress')).toBe(false);
    });

    it('returns true for any filter in the non-scoped views', () => {
      expect(isStatusFilterAllowedInView('my', 'all')).toBe(true);
      expect(isStatusFilterAllowedInView('my', 'todo')).toBe(true);
      expect(isStatusFilterAllowedInView('team', 'in_progress')).toBe(true);
      expect(isStatusFilterAllowedInView('unassigned', 'done')).toBe(true);
    });
  });
});


