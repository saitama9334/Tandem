import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowUpRight, Plus, UsersRound } from 'lucide-react';
import type { Team } from '@/types/models';
import { teamService } from '@/services';
import { Alert, Button, EmptyState, ErrorState, Input, Modal, Skeleton, Textarea } from '@/components/ui';
import { PageHeader } from '@/components/layout/PageHeader';
import { hasErrors, validateTeam, type FieldErrors } from '@/lib/validation';

export function TeamsPage() {
  const navigate = useNavigate();

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [teams, setTeams] = useState<Team[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setStatus('loading');
    setError(null);
    const result = await teamService.list();
    if (result.ok) {
      setTeams(result.data);
      setStatus('ready');
    } else {
      setTeams([]);
      setError(result.error.message);
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function openCreate() {
    setName('');
    setDescription('');
    setErrors({});
    setFormError(null);
    setCreateOpen(true);
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const nextErrors = validateTeam({ name, description });
    setErrors(nextErrors);
    if (hasErrors(nextErrors)) return;

    setCreating(true);
    const result = await teamService.create({ name, description });
    setCreating(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    setCreateOpen(false);
    navigate(`/app/teams/${result.data.id}`);
  }

  return (
    <div>
      <PageHeader
        title="Teams"
        description="A team is a shared home for projects. Each project inside a team keeps its own members and access."
        actions={
          <Button iconLeft={<Plus size={16} aria-hidden="true" />} onClick={openCreate}>
            New team
          </Button>
        }
      />

      {status === 'loading' && (
        <div className="prj-grid" aria-hidden="true">
          <Skeleton height={168} radius={14} />
          <Skeleton height={168} radius={14} />
        </div>
      )}

      {status === 'error' && (
        <ErrorState
          title="Teams could not be loaded"
          message={error ?? 'Try again in a moment.'}
          onRetry={() => void load()}
        />
      )}

      {status === 'ready' && teams.length === 0 && (
        <EmptyState
          icon={<UsersRound size={20} />}
          title="Create your first team"
          description="Invite people to a team, then choose which of your projects belong to it. Team membership alone does not open any project."
          action={
            <Button iconLeft={<Plus size={16} aria-hidden="true" />} onClick={openCreate}>
              New team
            </Button>
          }
        />
      )}

      {status === 'ready' && teams.length > 0 && (
        <>
          <p className="prj-count">
            {teams.length} {teams.length === 1 ? 'team' : 'teams'}
          </p>
          <div className="prj-grid">
            {teams.map((team) => (
              <article key={team.id} className="prj-card">
                <div className="prj-card__head">
                  <div className="prj-card__title-wrap">
                    <h3 className="prj-card__title">
                      <Link to={`/app/teams/${team.id}`} className="prj-card__link">
                        {team.name}
                      </Link>
                    </h3>
                  </div>
                </div>
                <p className="prj-card__desc">{team.description || 'No description yet.'}</p>
                <div className="prj-card__foot">
                  <span className="prj-card__meta">
                    {team.members.length} {team.members.length === 1 ? 'member' : 'members'}
                    <span aria-hidden="true">·</span>
                    {team.projects.length} {team.projects.length === 1 ? 'project' : 'projects'}
                  </span>
                  <Link to={`/app/teams/${team.id}`} className="prj-card__open">
                    Open team
                    <ArrowUpRight size={15} aria-hidden="true" />
                  </Link>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      <Modal
        open={createOpen}
        onClose={() => (creating ? undefined : setCreateOpen(false))}
        title="New team"
        description="Give the team a name. You can invite people after it is created."
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)} disabled={creating}>
              Cancel
            </Button>
            <Button type="submit" form="new-team-form" loading={creating}>
              Create team
            </Button>
          </>
        }
      >
        <form id="new-team-form" className="prj-form" onSubmit={handleCreate} noValidate>
          {formError && (
            <Alert tone="danger" title="Could not create the team">
              {formError}
            </Alert>
          )}
          <Input
            label="Team name"
            placeholder="For example: Study group"
            value={name}
            autoFocus
            maxLength={60}
            onChange={(event) => {
              setName(event.target.value);
              if (errors.name) setErrors((prev) => ({ ...prev, name: '' }));
            }}
            error={errors.name || undefined}
          />
          <Textarea
            label="Description"
            optional
            rows={3}
            placeholder="What is this team for?"
            value={description}
            maxLength={240}
            onChange={(event) => {
              setDescription(event.target.value);
              if (errors.description) setErrors((prev) => ({ ...prev, description: '' }));
            }}
            error={errors.description || undefined}
            hint={`${description.trim().length}/240 characters.`}
          />
        </form>
      </Modal>
    </div>
  );
}
