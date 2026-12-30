import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';
import { Logo } from '@/components/ui';
import './auth.css';

interface AuthLayoutProps {
  title: string;
  subtitle: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}

const asidePoints = [
  'Create a personal project in seconds. No team setup needed.',
  'Keep files, tasks and review in one place, not four tools.',
  'Add collaborators later, with clear project-level roles.',
];

/** Two-column frame for the sign-in, sign-up and account entry screens. */
export function AuthLayout({ title, subtitle, children, footer }: AuthLayoutProps) {
  return (
    <div className="auth">
      <div className="auth__main">
        <header className="auth__bar">
          <Link to="/" aria-label="Tandem home" className="auth__brand">
            <Logo size="sm" />
          </Link>
          <Link to="/" className="auth__back">
            Back to home
          </Link>
        </header>

        <div className="auth__content">
          <div className="auth__card">
            <h1 className="auth__title">{title}</h1>
            <p className="auth__subtitle">{subtitle}</p>
            {children}
          </div>
          {footer && <div className="auth__footer">{footer}</div>}
        </div>

        <p className="auth__legal">Tandem build · Accounts, projects and invitations</p>
      </div>

      <aside className="auth__aside" aria-label="About Tandem">
        <div className="auth__aside-inner">
          <span className="eyebrow">Why Tandem</span>
          <p className="auth__quote">
            Complexity underneath.
            <br />
            Simplicity on top.
          </p>
          <ul className="auth__points">
            {asidePoints.map((point) => (
              <li key={point}>
                <span className="auth__point-icon" aria-hidden="true">
                  <Check size={13} strokeWidth={2.4} />
                </span>
                {point}
              </li>
            ))}
          </ul>
          <p className="auth__aside-note">
            Accounts, personal projects and project invitations are live. Editing, teams and live collaboration
            arrive in later phases.
          </p>
        </div>
      </aside>
    </div>
  );
}
