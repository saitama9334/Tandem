import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CheckSquare, Plus, Trash2 } from 'lucide-react';
import type { MembershipRole, Project, ProjectTask, TaskPriority, TaskStatus } from '@/types/models';
import { taskService } from '@/services';
import {
  VIEW_LABELS,
  scopedByView,
  viewCounts,
  selectTasks,
  type TasksView,
} from './taskCoordination';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  Select,
  Skeleton,
  Textarea,
  type BadgeTone,
} from '@/components/ui';
import { formatRelativeDate } from '@/lib/format';

const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Completed',
};

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

const PRIORITY_TONES: Record<TaskPriority, BadgeTone> = {
  low: 'outline',
  medium: 'info',
  high: 'warn',
};

const ROLE_LABELS: Record<MembershipRole, string> = {
  owner: 'Project owner',
  admin: 'Project admin',
  member: 'Project member',
  viewer: 'Viewer',
};

interface TasksPanelProps {
  project: Project;
  canEdit: boolean;
  currentUserId?: string;
}

interface TaskFormState {
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeId: string;
}

const EMPTY_FORM: TaskFormState = {
  title: '',
  description: '',
  status: 'todo',
  priority: 'medium',
  assigneeId: '',
};

function taskViewLabel(view: TasksView): string {
  if (view === 'recent') return 'Recently completed';
  return VIEW_LABELS[view];
}

function renderEmptyHint({
  tasks,
  view,
  filter,
}: {
  tasks: ProjectTask[];
  view: TasksView;
  filter: TaskStatus | 'all';
}): string {
  // Project-wide state: no tasks at all.
  if (tasks.length === 0) {
    return 'No tasks yet.';
  }

  const scopedBeforeFilter = scopedByView(tasks, view);

  if (scopedBeforeFilter.length === 0) {
    // Selected view has no tasks at all (before the status filter).
    if (view === 'my') return 'No tasks assigned to you yet. Open an unassigned task to claim it.';
    if (view === 'unassigned') return 'No unassigned tasks. Every task already has an owner.';
    if (view === 'recent') return 'No completed tasks yet. Completed tasks will appear here.';
    return 'No tasks match this view.';
  }

  if (filter !== 'all') {
    // View has tasks, but the active status filter excludes them.
    const activeFilter = filter;
    const activeTotals = tasks.filter((task) => task.status === activeFilter).length;

    if (view === 'recent') {
      return 'No completed tasks yet. Completed tasks will appear here.';
    }

    if (view === 'my') {
      if (activeTotals === 0) {
        return 'No tasks with this status are assigned to you yet.';
      }
      return 'No tasks assigned to you have this status. Try a different status filter to see them.';
    }

    if (view === 'unassigned') {
      if (activeTotals === 0) {
        return 'No unassigned tasks.';
      }
      return 'No unassigned tasks have this status. Try a different status filter to see them.';
    }

    if (view === 'team') {
      if (activeTotals === 0) {
        return 'No tasks have this status yet.';
      }
      return 'No tasks have this status yet. Try a different status filter to see tasks with another status.';
    }
  }

  // View has tasks and filter is all, but visible is empty because the view/scope excludes them.
  if (view === 'my') return 'No tasks assigned to you yet. Open an unassigned task to claim it.';
  if (view === 'unassigned') return 'No unassigned tasks. Every task already has an owner.';
  if (view === 'recent') return 'No completed tasks yet. Completed tasks will appear here.';
  return 'No tasks match this view.';
}

export function TasksPanel({ project, canEdit, currentUserId }: TasksPanelProps) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<TasksView>('team');
  const [filter, setFilter] = useState<'all' | TaskStatus>('all');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProjectTask | null>(null);
  const [form, setForm] = useState<TaskFormState>(EMPTY_FORM);
  const [fieldErrors, setFieldErrors] = useState<{ title?: string; description?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setStatus('loading');
    setError(null);
    const result = await taskService.list(project.id);
    if (result.ok) {
      setTasks(result.data);
      setStatus('ready');
    } else {
      setTasks([]);
      setError(result.error.message);
      setStatus('error');
    }
  }, [project.id]);

  useEffect(() => {
    void load();
  }, [load]);

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFieldErrors({});
    setFormError(null);
    setConfirmDelete(false);
    setModalOpen(true);
  }

  function openTask(task: ProjectTask) {
    setEditing(task);
    setForm({
      title: task.title,
      description: task.description,
      status: task.status,
      priority: task.priority,
      assigneeId: task.assigneeId ?? '',
    });
    setFieldErrors({});
    setFormError(null);
    setConfirmDelete(false);
    setModalOpen(true);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit) return;
    setFormError(null);
    const nextErrors: { title?: string; description?: string } = {};
    if (form.title.trim().length < 1) nextErrors.title = 'Enter a short task title.';
    else if (form.title.trim().length > 120) nextErrors.title = 'Use 120 characters or fewer.';
    if (form.description.trim().length > 2000) nextErrors.description = 'Use 2000 characters or fewer.';
    setFieldErrors(nextErrors);
    if (nextErrors.title || nextErrors.description) return;

    setSaving(true);
    const input = {
      title: form.title,
      description: form.description,
      status: form.status,
      priority: form.priority,
      assigneeId: form.assigneeId || null,
    };
    const result = editing
      ? await taskService.update(editing.id, project.id, input)
      : await taskService.create(project.id, input);
    setSaving(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    setModalOpen(false);
    setEditing(null);
    await load();
  }

  async function handleStatusChange(task: ProjectTask, next: TaskStatus) {
    if (!canEdit) return;
    setActionError(null);
    setBusyTaskId(task.id);
    const result = await taskService.setStatus(task.id, project.id, next);
    setBusyTaskId(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    await load();
  }

  async function handleClaim(task: ProjectTask) {
    if (!canEdit) return;
    setActionError(null);
    setBusyTaskId(task.id);
    const result = await taskService.claim(task.id, project.id);
    setBusyTaskId(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    await load();
  }

  async function handleRelease(task: ProjectTask) {
    if (!canEdit) return;
    setActionError(null);
    setBusyTaskId(task.id);
    const result = await taskService.release(task.id, project.id);
    setBusyTaskId(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    await load();
  }

  async function handleDelete() {
    if (!editing || !canEdit) return;
    setDeleting(true);
    setFormError(null);
    const result = await taskService.remove(editing.id, project.id);
    setDeleting(false);
    if (!result.ok) {
      setFormError(result.error.message);
      setConfirmDelete(false);
      return;
    }
    setModalOpen(false);
    setEditing(null);
    await load();
  }

  const counts: Record<'all' | TaskStatus, number> = {
    all: tasks.length,
    todo: tasks.filter((task) => task.status === 'todo').length,
    in_progress: tasks.filter((task) => task.status === 'in_progress').length,
    done: tasks.filter((task) => task.status === 'done').length,
  };
  const viewCount = viewCounts(tasks, currentUserId);
  const visible = selectTasks({
    tasks,
    view,
    status: filter,
    currentUserId,
  });
  const canAssign = project.role === 'owner' || project.role === 'admin';

  return (
    <div className="tasks">
      <div className="tasks__bar">
        <div className="tasks__views" role="group" aria-label="Choose a task view">
          {(['my', 'unassigned', 'team', 'recent'] as TasksView[]).map((v) => (
            <button
              key={v}
              type="button"
              className={`tasks__view${view === v ? ' is-active' : ''}`}
              aria-pressed={view === v}
              onClick={() => setView(v)}
            >
              {taskViewLabel(v)}
              <span className="tasks__count">{viewCount[v]}</span>
            </button>
          ))}
        </div>
        <div className="tasks__filters" role="group" aria-label="Filter tasks by status">
          {(['all', 'todo', 'in_progress', 'done'] as const).map((key) => (
            <button
              key={key}
              type="button"
              className={`tasks__filter${filter === key ? ' is-active' : ''}`}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {key === 'all' ? 'All' : STATUS_LABELS[key]}
              <span className="tasks__count">{counts[key]}</span>
            </button>
          ))}
        </div>
        {canEdit && (
          <Button size="sm" iconLeft={<Plus size={15} aria-hidden="true" />} onClick={openCreate}>
            New task
          </Button>
        )}
      </div>

      {!canEdit && (
        <p className="ws__side-note">You have read-only access to this project, so you can view tasks but not change them.</p>
      )}

      {actionError && (
        <Alert tone="danger" title="The task could not be updated" className="tasks__alert">
          {actionError}
        </Alert>
      )}

      {status === 'loading' && (
        <div aria-hidden="true">
          <Skeleton height={64} radius={12} />
          <div style={{ height: 10 }} />
          <Skeleton height={64} radius={12} />
          <div style={{ height: 10 }} />
          <Skeleton height={64} radius={12} />
        </div>
      )}

      {status === 'error' && (
        <ErrorState
          title="Tasks could not be loaded"
          message={error ?? 'Try again in a moment.'}
          onRetry={() => void load()}
        />
      )}

      {status === 'ready' && tasks.length === 0 && (
        <EmptyState
          compact
          icon={<CheckSquare size={18} />}
          title="No tasks yet"
          description={
            canEdit
              ? 'Create the first task to plan what needs to happen. Tasks are visible to project members only.'
              : 'This project has no tasks yet.'
          }
          action={
            canEdit ? (
              <Button size="sm" iconLeft={<Plus size={15} aria-hidden="true" />} onClick={openCreate}>
                New task
              </Button>
            ) : undefined
          }
        />
      )}

      {status === 'ready' && tasks.length > 0 && visible.length === 0 && (
        <p className="ws__tree-empty">
          {renderEmptyHint({ tasks, view, filter })}
        </p>
      )}

      {status === 'ready' && visible.length > 0 && (
        <ul className="tasks__list">
          {visible.map((task) => (
            <li key={task.id} className={`tasks__item tasks__item--${task.status}`}>
              <div className="tasks__main">
                <button type="button" className="tasks__title" onClick={() => openTask(task)}>
                  {task.title}
                </button>
                {task.description && <p className="tasks__desc">{task.description}</p>}
                <div className="tasks__meta">
                  <Avatar name={task.assigneeName ?? 'Unassigned'} size="sm" />
                  <Badge tone={PRIORITY_TONES[task.priority]}>{PRIORITY_LABELS[task.priority]} priority</Badge>
                  <span className="tasks__meta-text">
                    {task.assigneeId === currentUserId
                      ? 'Assigned to you'
                      : task.assigneeName
                        ? `Assigned to ${task.assigneeName}`
                        : 'Unassigned'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="tasks__meta-text">Updated {formatRelativeDate(task.updatedAt)}</span>
                </div>
              </div>
              <div className="tasks__side">
                {canEdit ? (
                  <>
                    <Select
                      label="Status"
                      value={task.status}
                      disabled={busyTaskId === task.id}
                      className="tasks__status-select"
                      onChange={(event) => void handleStatusChange(task, event.target.value as TaskStatus)}
                    >
                      <option value="todo">To do</option>
                      <option value="in_progress">In progress</option>
                      <option value="done">Completed</option>
                    </Select>
                    {task.assigneeId ? (
                      (task.assigneeId === currentUserId || project.role === 'owner' || project.role === 'admin') && (
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={busyTaskId === task.id}
                          disabled={busyTaskId === task.id}
                          onClick={() => void handleRelease(task)}
                        >
                          Release
                        </Button>
                      )
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={busyTaskId === task.id}
                        disabled={busyTaskId === task.id}
                        onClick={() => void handleClaim(task)}
                      >
                        Claim
                      </Button>
                    )}
                  </>
                ) : (
                  <Badge tone="neutral">{STATUS_LABELS[task.status]}</Badge>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <Modal
        open={modalOpen}
        onClose={() => (saving || deleting ? undefined : setModalOpen(false))}
        title={editing ? (canEdit ? 'Task details' : 'Task') : 'New task'}
        description={
          canEdit
            ? 'Tasks belong to this project and are visible to its members only.'
            : 'You can read this task. Only project owners, admins and members can change it.'
        }
        footer={
          canEdit ? (
            <>
              {editing && (
                <Button
                  variant={confirmDelete ? 'danger' : 'ghost'}
                  iconLeft={<Trash2 size={15} aria-hidden="true" />}
                  loading={deleting}
                  onClick={() => (confirmDelete ? void handleDelete() : setConfirmDelete(true))}
                  disabled={saving}
                >
                  {confirmDelete ? 'Confirm delete' : 'Delete'}
                </Button>
              )}
              <span style={{ flex: 1 }} />
              <Button variant="secondary" onClick={() => setModalOpen(false)} disabled={saving || deleting}>
                Cancel
              </Button>
              <Button type="submit" form="task-form" loading={saving} disabled={deleting}>
                {editing ? 'Save changes' : 'Create task'}
              </Button>
            </>
          ) : (
            <Button onClick={() => setModalOpen(false)}>Close</Button>
          )
        }
      >
        {canEdit ? (
          <form id="task-form" className="prj-form" onSubmit={handleSubmit} noValidate>
            {formError && (
              <Alert tone="danger" title="Could not save the task">
                {formError}
              </Alert>
            )}
            <Input
              label="Title"
              placeholder="For example: Add a search page"
              value={form.title}
              autoFocus
              maxLength={120}
              onChange={(event) => {
                setForm((prev) => ({ ...prev, title: event.target.value }));
                if (fieldErrors.title) setFieldErrors((prev) => ({ ...prev, title: '' }));
              }}
              error={fieldErrors.title || undefined}
            />
            <Textarea
              label="Description"
              optional
              rows={4}
              placeholder="What needs to be done?"
              value={form.description}
              maxLength={2000}
              onChange={(event) => {
                setForm((prev) => ({ ...prev, description: event.target.value }));
                if (fieldErrors.description) setFieldErrors((prev) => ({ ...prev, description: '' }));
              }}
              error={fieldErrors.description || undefined}
            />
            <div className="tasks__form-row">
              <Select
                label="Status"
                value={form.status}
                onChange={(event) => setForm((prev) => ({ ...prev, status: event.target.value as TaskStatus }))}
              >
                <option value="todo">To do</option>
                <option value="in_progress">In progress</option>
                <option value="done">Completed</option>
              </Select>
              <Select
                label="Priority"
                value={form.priority}
                onChange={(event) => setForm((prev) => ({ ...prev, priority: event.target.value as TaskPriority }))}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </Select>
            </div>
            <Select
              label="Assignee"
              optional
              value={form.assigneeId}
              disabled={!canAssign}
              onChange={(event) => setForm((prev) => ({ ...prev, assigneeId: event.target.value }))}
              hint={
                canAssign
                  ? 'Only people in this project can be assigned.'
                  : 'Only project owners and admins can reassign tasks. Use Claim or Release for your own assignment.'
              }
            >
              <option value="">Unassigned</option>
              {project.members.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.name} ({ROLE_LABELS[member.role]})
                </option>
              ))}
            </Select>
            {editing && (
              <p className="ws__side-note">
                Created by {editing.createdByName} on {formatRelativeDate(editing.createdAt)}.
              </p>
            )}
          </form>
        ) : (
          editing && (
            <div className="tasks__detail">
              <h3 className="tasks__detail-title">{editing.title}</h3>
              <p className="tasks__detail-desc">{editing.description || 'No description.'}</p>
              <dl className="ws__meta">
                <div>
                  <dt>Status</dt>
                  <dd>{STATUS_LABELS[editing.status]}</dd>
                </div>
                <div>
                  <dt>Priority</dt>
                  <dd>{PRIORITY_LABELS[editing.priority]}</dd>
                </div>
                <div>
                  <dt>Assignee</dt>
                  <dd>{editing.assigneeName ?? 'Unassigned'}</dd>
                </div>
                <div>
                  <dt>Created by</dt>
                  <dd>{editing.createdByName}</dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>{formatRelativeDate(editing.createdAt)}</dd>
                </div>
                <div>
                  <dt>Updated</dt>
                  <dd>{formatRelativeDate(editing.updatedAt)}</dd>
                </div>
              </dl>
            </div>
          )
        )}
      </Modal>
    </div>
  );
}
