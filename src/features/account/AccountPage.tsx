import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import { Alert, Avatar, Badge, Button, Input, Textarea } from '@/components/ui';
import { PageHeader } from '@/components/layout/PageHeader';
import { useAuth } from '@/features/auth/AuthProvider';
import { formatDate } from '@/lib/format';
import { hasErrors, normalizeHandle, validateProfile, type FieldErrors } from '@/lib/validation';

type Values = {
  name: string;
  handle: string;
  bio: string;
};

export function AccountPage() {
  const navigate = useNavigate();
  const { user, updateProfile, signOut } = useAuth();

  const [values, setValues] = useState<Values>({
    name: user?.name ?? '',
    handle: user?.handle ?? '',
    bio: user?.bio ?? '',
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  if (!user) return null;

  function update(field: keyof Values, value: string) {
    setValues((prev) => ({ ...prev, [field]: value }));
    setSaved(false);
    setFormError(null);
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    setFormError(null);

    const nextErrors = validateProfile({ ...values, workspaceName: user?.onboarding.workspaceName ?? 'My workspace' });
    setErrors(nextErrors);
    if (hasErrors(nextErrors)) return;

    setSaving(true);
    const result = await updateProfile({
      name: values.name,
      handle: normalizeHandle(values.handle),
      bio: values.bio,
      // Workspace name and defaults are edited on the Settings page.
      workspaceName: user?.onboarding.workspaceName ?? 'My workspace',
    });

    setSaving(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }

    setSaved(true);
  }

  async function handleSignOut() {
    setSigningOut(true);
    await signOut();
    navigate('/', { replace: true });
  }

  return (
    <div className="acc">
      <PageHeader title="Account" description="Manage your profile, workspace name and session." />

      <div className="acc__grid">
        <form className="acc__form" onSubmit={handleSubmit} noValidate>
          <div className="acc__identity">
            <Avatar name={values.name || user.name} size="lg" />
            <div>
              <p className="acc__identity-name">{values.name || user.name}</p>
              <p className="acc__identity-mail">{user.email}</p>
            </div>
            <Badge tone="accent">Account</Badge>
          </div>

          {formError && (
            <Alert tone="danger" title="Profile not saved">
              {formError}
            </Alert>
          )}
          {saved && (
            <Alert tone="success" title="Profile saved">
              Your profile was updated.
            </Alert>
          )}

          <div className="acc__section">
            <h2 className="acc__h2">Profile</h2>
            <div className="acc__fields">
              <Input
                label="Full name"
                value={values.name}
                autoComplete="name"
                maxLength={60}
                onChange={(event) => update('name', event.target.value)}
                error={errors.name}
              />
              <Input
                label="Username"
                prefix="@"
                value={values.handle}
                maxLength={24}
                hint="Lowercase letters, numbers and hyphens. This is how collaborators see you."
                onChange={(event) => update('handle', event.target.value)}
                error={errors.handle}
              />
              <Textarea
                label="Bio"
                optional
                rows={3}
                placeholder="What do you like to build?"
                value={values.bio}
                maxLength={200}
                onChange={(event) => update('bio', event.target.value)}
                error={errors.bio}
                hint={`${values.bio.trim().length}/200 characters`}
              />
            </div>
          </div>

          <p className="acc__hint-row">
            Workspace name and experience level are in{' '}
            <Link to="/app/settings">Settings</Link>.
          </p>

          <div className="acc__actions">
            <Button type="submit" loading={saving}>
              Save changes
            </Button>
          </div>
        </form>

        <aside className="acc__side">
          <section className="acc__panel">
            <h2 className="acc__h2">Account details</h2>
            <dl className="acc__details">
              <div>
                <dt>Email</dt>
                <dd>{user.email}</dd>
              </div>
              <div>
                <dt>Member since</dt>
                <dd>{formatDate(user.createdAt)}</dd>
              </div>
              <div>
                <dt>User ID</dt>
                <dd className="mono acc__id">{user.id}</dd>
              </div>
            </dl>
          </section>

          <section className="acc__panel">
            <h2 className="acc__h2">Teams and access</h2>
            <p className="acc__panel-text">
              Teams, team invitations and project sharing are live. Team membership does not by itself grant access
              to a project. Each project keeps its own members, and only a project owner or admin can invite
              people, change roles or remove them from a project.
            </p>
            <Link to="/app/teams" className="acc__hint-row">
              Open teams
            </Link>
          </section>

          <section className="acc__panel">
            <h2 className="acc__h2">Session</h2>
            <p className="acc__panel-text">
              Signing out ends this session on this browser. Your projects and profile stay in your account.
            </p>
            <Button
              variant="secondary"
              iconLeft={<LogOut size={15} aria-hidden="true" />}
              loading={signingOut}
              onClick={handleSignOut}
            >
              Sign out
            </Button>
          </section>
        </aside>
      </div>
    </div>
  );
}
