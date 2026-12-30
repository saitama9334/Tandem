import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { ExperienceLevel } from '@/types/models';
import { Alert, Button, Input, Select } from '@/components/ui';
import { PageHeader } from '@/components/layout/PageHeader';
import { useAuth } from '@/features/auth/AuthProvider';

/**
 * Workspace settings. Saves through the same profile update as the account
 * page, so values stay in one place. Only settings that really work appear here.
 */
export function SettingsPage() {
  const { user, updateProfile } = useAuth();

  const [workspaceName, setWorkspaceName] = useState(user?.onboarding.workspaceName ?? '');
  const [experience, setExperience] = useState<ExperienceLevel | ''>(user?.onboarding.experience ?? '');
  const [nameError, setNameError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  if (!user) return null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    setFormError(null);

    const trimmed = workspaceName.trim();
    if (trimmed.length < 2) {
      setNameError('Use at least 2 characters.');
      return;
    }
    if (trimmed.length > 40) {
      setNameError('Use 40 characters or fewer.');
      return;
    }
    setNameError(undefined);

    setSaving(true);
    const result = await updateProfile({
      workspaceName: trimmed,
      experience: experience || null,
    });
    setSaving(false);

    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    setSaved(true);
  }

  return (
    <div className="set">
      <PageHeader title="Settings" description="Workspace name and defaults. Profile and session live on your account page." />

      <form className="acc__form set__form" onSubmit={handleSubmit} noValidate>
        {formError && (
          <Alert tone="danger" title="Settings not saved">
            {formError}
          </Alert>
        )}
        {saved && (
          <Alert tone="success" title="Settings saved">
            Your workspace settings were updated.
          </Alert>
        )}

        <div className="acc__section">
          <h2 className="acc__h2">Workspace</h2>
          <div className="acc__fields">
            <Input
              label="Workspace name"
              value={workspaceName}
              maxLength={40}
              hint="Shown in the sidebar and on your dashboard."
              onChange={(event) => {
                setWorkspaceName(event.target.value);
                setSaved(false);
                if (nameError) setNameError(undefined);
              }}
              error={nameError}
            />
            <Select
              label="Experience level"
              value={experience}
              onChange={(event) => {
                setExperience(event.target.value as ExperienceLevel | '');
                setSaved(false);
              }}
              hint="Used to choose sensible defaults. It does not limit any feature."
            >
              <option value="">Not set</option>
              <option value="beginner">I am a beginner</option>
              <option value="learning">I am still learning</option>
              <option value="experienced">I have experience</option>
            </Select>
          </div>
        </div>

        <div className="acc__actions">
          <Button type="submit" loading={saving}>
            Save settings
          </Button>
        </div>
      </form>

      <p className="set__note">
        Need to change your name, handle or bio? Open <Link to="/app/account">Account</Link>.
      </p>
    </div>
  );
}
