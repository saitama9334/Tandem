import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, BookOpen, Code2, LogOut, Sprout, UserRound, UsersRound } from 'lucide-react';
import type { ExperienceLevel, WorkMode } from '@/types/models';
import { Alert, Button, Input, Logo } from '@/components/ui';
import { useAuth } from '@/features/auth/AuthProvider';
import { cn } from '@/lib/cn';
import { firstName } from '@/lib/format';
import { safeNextPath } from '@/lib/next';
import './onboarding.css';

const TOTAL_STEPS = 3;

const experienceOptions: Array<{ value: ExperienceLevel; title: string; text: string; icon: typeof Sprout }> = [
  { value: 'beginner', title: 'I am a beginner', text: 'I am new to building software and want clear guidance.', icon: Sprout },
  { value: 'learning', title: 'I am still learning', text: 'I have built a few things and want to grow with real projects.', icon: BookOpen },
  { value: 'experienced', title: 'I have experience', text: 'I know the tools and want a calmer shared workspace.', icon: Code2 },
];

const workModeOptions: Array<{ value: WorkMode; title: string; text: string; icon: typeof UserRound }> = [
  { value: 'solo', title: 'Start on my own', text: 'Create a personal project first. You can invite people later.', icon: UserRound },
  { value: 'team', title: 'Build with a team', text: 'Invite people to a project when you are ready. You do not need a team to start.', icon: UsersRound },
];

export function OnboardingPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user, completeOnboarding, signOut } = useAuth();

  const next = safeNextPath(searchParams.get('next'));
  const invited = searchParams.get('invited') === '1';

  const [step, setStep] = useState(0);
  const [experience, setExperience] = useState<ExperienceLevel | null>(null);
  const [workMode, setWorkMode] = useState<WorkMode | null>(null);
  const [workspaceName, setWorkspaceName] = useState(
    user?.onboarding.workspaceName || `${user ? firstName(user.name) : 'My'}\u2019s workspace`,
  );
  const [nameError, setNameError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!user) return null;
  const currentUser = user;

  const canContinue =
    step === 0 ? experience !== null : step === 1 ? workMode !== null : workspaceName.trim().length >= 2;

  function goNext() {
    setFormError(null);
    if (!canContinue) return;
    if (step < TOTAL_STEPS - 1) {
      setStep((current) => current + 1);
      return;
    }
    void finish();
  }

  async function finish() {
    if (!experience || !workMode) {
      setFormError('Some answers are missing. Go back and complete each step.');
      return;
    }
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
    setSubmitting(true);
    const result = await completeOnboarding({ experience, workMode, workspaceName: trimmed });
    setSubmitting(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    navigate(next ?? '/app', { replace: true });
  }

  /** Save defaults only. Onboarding is optional; users can start a project right away. */
  async function skip() {
    setFormError(null);
    const fallback = `${firstName(currentUser.name)}\u2019s workspace`.slice(0, 40);
    const trimmed = workspaceName.trim();
    const name = trimmed.length >= 2 && trimmed.length <= 40 ? trimmed : fallback;
    setSubmitting(true);
    const result = await completeOnboarding({ workspaceName: name });
    setSubmitting(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    navigate(next ?? '/app', { replace: true });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    goNext();
  }

  async function handleExit() {
    await signOut();
    navigate('/', { replace: true });
  }

  return (
    <div className="onb">
      <header className="onb__bar">
        <Logo size="sm" />
        <div className="onb__bar-right">
          <span className="onb__step-count">
            Step {step + 1} of {TOTAL_STEPS}
          </span>
          <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={handleExit}>
            <LogOut size={15} aria-hidden="true" />
            <span className="ui-btn__label">Exit setup</span>
          </button>
        </div>
      </header>

      <div className="onb__wrap">
        {invited && (
          <Alert tone="success" className="onb__alert" title="You joined a project">
            This setup is optional. Finish it, or skip it to open your project now.
          </Alert>
        )}

        <div className="onb__progress" role="progressbar" aria-valuemin={1} aria-valuemax={TOTAL_STEPS} aria-valuenow={step + 1} aria-label="Onboarding progress">
          {Array.from({ length: TOTAL_STEPS }, (_, index) => (
            <span key={index} className={cn('onb__progress-seg', index <= step && 'is-active')} />
          ))}
        </div>

        <form className="onb__card" onSubmit={handleSubmit} noValidate>
          {formError && (
            <Alert tone="danger" className="onb__alert" title="Could not save your answers">
              {formError}
            </Alert>
          )}

          {step === 0 && (
            <div className="onb__step">
              <p className="eyebrow">About you</p>
              <h1 className="onb__title">How much experience do you have?</h1>
              <p className="onb__lead">
                This helps us choose sensible defaults. It does not limit what you can do, and you can change it
                later in settings.
              </p>
              <div className="onb__options" role="radiogroup" aria-label="Experience level">
                {experienceOptions.map((option) => (
                  <OptionCard
                    key={option.value}
                    selected={experience === option.value}
                    onSelect={() => setExperience(option.value)}
                    icon={<option.icon size={18} aria-hidden="true" />}
                    title={option.title}
                    text={option.text}
                  />
                ))}
              </div>
              {experience === null && <p className="onb__hint">Choose one option to continue.</p>}
            </div>
          )}

          {step === 1 && (
            <div className="onb__step">
              <p className="eyebrow">How you work</p>
              <h1 className="onb__title">How will you start building?</h1>
              <p className="onb__lead">
                You never need a team to create a project. Start on your own, then invite people to a project when
                it makes sense.
              </p>
              <div className="onb__options" role="radiogroup" aria-label="Work mode">
                {workModeOptions.map((option) => (
                  <OptionCard
                    key={option.value}
                    selected={workMode === option.value}
                    onSelect={() => setWorkMode(option.value)}
                    icon={<option.icon size={18} aria-hidden="true" />}
                    title={option.title}
                    text={option.text}
                  />
                ))}
              </div>
              {workMode === null && <p className="onb__hint">Choose one option to continue.</p>}
            </div>
          )}

          {step === 2 && (
            <div className="onb__step">
              <p className="eyebrow">Your workspace</p>
              <h1 className="onb__title">Name your workspace</h1>
              <p className="onb__lead">
                This is the home for your projects. The name appears in the sidebar, and you can rename it at any
                time in settings.
              </p>
              <div className="onb__name">
                <Input
                  label="Workspace name"
                  value={workspaceName}
                  maxLength={40}
                  autoFocus
                  onChange={(event) => {
                    setWorkspaceName(event.target.value);
                    if (nameError) setNameError(undefined);
                  }}
                  error={nameError}
                  hint={`${workspaceName.trim().length}/40 characters`}
                />
              </div>
              <dl className="onb__summary">
                <div>
                  <dt>Experience</dt>
                  <dd>{experienceOptions.find((option) => option.value === experience)?.title ?? 'Not set'}</dd>
                </div>
                <div>
                  <dt>Starting mode</dt>
                  <dd>{workModeOptions.find((option) => option.value === workMode)?.title ?? 'Not set'}</dd>
                </div>
              </dl>
            </div>
          )}

          <div className="onb__actions">
            {step > 0 ? (
              <Button
                variant="ghost"
                size="lg"
                iconLeft={<ArrowLeft size={16} aria-hidden="true" />}
                onClick={() => setStep((current) => current - 1)}
              >
                Back
              </Button>
            ) : (
              <Button variant="ghost" size="lg" loading={submitting} onClick={() => void skip()}>
                Skip for now
              </Button>
            )}
            <Button
              type="submit"
              size="lg"
              loading={submitting}
              disabled={!canContinue}
              iconRight={step < TOTAL_STEPS - 1 ? <ArrowRight size={16} aria-hidden="true" /> : undefined}
            >
              {step < TOTAL_STEPS - 1 ? 'Continue' : 'Open my workspace'}
            </Button>
          </div>
        </form>

        {step > 0 && (
          <p className="onb__skip-note">
            Setup is optional.{' '}
            <button type="button" className="onb__skip-link" disabled={submitting} onClick={() => void skip()}>
              Skip for now
            </button>
          </p>
        )}
      </div>
    </div>
  );
}

interface OptionCardProps {
  selected: boolean;
  onSelect: () => void;
  icon: React.ReactNode;
  title: string;
  text: string;
}

function OptionCard({ selected, onSelect, icon, title, text }: OptionCardProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className={cn('onb__option', selected && 'is-selected')}
      onClick={onSelect}
    >
      <span className="onb__option-icon">{icon}</span>
      <span className="onb__option-text">
        <span className="onb__option-title">{title}</span>
        <span className="onb__option-desc">{text}</span>
      </span>
      <span className="onb__radio" aria-hidden="true" />
    </button>
  );
}
