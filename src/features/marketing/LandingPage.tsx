import { Link } from 'react-router-dom';
import { ArrowRight, Check, CircleDashed } from 'lucide-react';
import { buttonClassName } from '@/components/ui';
import { MarketingFooter, MarketingHeader } from './MarketingHeader';
import { WorkspacePreview } from './WorkspacePreview';
import './marketing.css';

const principles = [
  {
    n: '01',
    title: 'One place to work',
    text: 'Files, tasks, review and running code belong in one workspace. You do not need to stitch together four tools to ship a small idea.',
  },
  {
    n: '02',
    title: 'Calm by default',
    text: 'The interface shows what you need now. Advanced controls stay close, but they do not crowd the screen or slow down a beginner.',
  },
  {
    n: '03',
    title: 'Power when you need it',
    text: 'Version history, permissions and review sit underneath. Experienced developers keep real control without managing it on day one.',
  },
];

const workflow = [
  { step: 'Create', text: 'Make a real account, then start a personal project. No team setup needed.', state: 'now', note: 'Live' },
  { step: 'Build', text: 'Open the workspace, read the project files and track work in tasks.', state: 'part', note: 'Viewer and tasks' },
  { step: 'Invite', text: 'Share a link. The database checks it when someone accepts.', state: 'part', note: 'Project and team links' },
  { step: 'Review', text: 'Propose a change, discuss it and approve it together.', state: 'next', note: 'Planned' },
  { step: 'Run', text: 'Execute and preview the project in a safe environment.', state: 'next', note: 'Planned' },
] as const;

const available = [
  'Real accounts with email, password or Google',
  'Password recovery by email',
  'Guided onboarding you can skip',
  'Personal projects stored in PostgreSQL',
  'Project invitations checked on the server',
  'Teams with owner and members',
  'Team invitations you create, share and revoke in the app',
  'Project tasks with status, priority and assignee',
  'Dashboard with real project state',
  'Workspace with a file editor, folders and autosave',
  'Profile and workspace settings',
];

const planned = [
  'Invite links for projects you create from the app',
  'File version history and restore',
  'Live collaboration and presence',
  'Review and approval flow',
  'Safe code execution, terminal and preview',
  'Contextual AI assistance',
];

export function LandingPage() {
  return (
    <div className="mkt" id="top">
      <a href="#main" className="skip-link">
        Skip to main content
      </a>
      <MarketingHeader />

      <main id="main">
        {/* Hero */}
        <section className="mkt-hero">
          <div className="mkt-container">
            <div className="mkt-hero__copy">
              <span className="mkt-pill">
                <span className="mkt-pill__dot" aria-hidden="true" />
                Collaborative development environment
              </span>
              <h1 className="mkt-hero__title">
                Build together
                <br />
                without the complexity.
              </h1>
              <p className="mkt-hero__lead">
                Tandem is a browser-based workspace for people who build software together. Simple on the surface.
                Real engineering underneath.
              </p>
              <div className="mkt-hero__actions">
                <Link to="/signup" className={buttonClassName('primary', 'lg')}>
                  Start building
                  <ArrowRight size={17} aria-hidden="true" />
                </Link>
                <a href="#workflow" className={buttonClassName('secondary', 'lg')}>
                  See how it works
                </a>
              </div>
              <p className="mkt-hero__fine">
                Create a real account in a few seconds. Start with a personal project, and invite people when you
                are ready.
              </p>
            </div>

            <WorkspacePreview />
          </div>
        </section>

        {/* Approach */}
        <section className="mkt-section" id="approach">
          <div className="mkt-container">
            <div className="mkt-section__head">
              <span className="eyebrow">The approach</span>
              <h2 className="mkt-h2">
                Complexity underneath.
                <br />
                Simplicity on top.
              </h2>
              <p className="mkt-section__lead">
                Traditional collaboration asks a beginner to learn repositories, branches, merges and permissions
                before writing a useful line of code. Tandem keeps the engineering and removes the wall around it.
              </p>
            </div>

            <ol className="mkt-principles">
              {principles.map((item) => (
                <li key={item.n} className="mkt-principle">
                  <span className="mkt-principle__n mono">{item.n}</span>
                  <h3>{item.title}</h3>
                  <p>{item.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Workflow */}
        <section className="mkt-section mkt-section--band" id="workflow">
          <div className="mkt-container">
            <div className="mkt-section__head mkt-section__head--row">
              <div>
                <span className="eyebrow">The workflow</span>
                <h2 className="mkt-h2">From first idea to shared build.</h2>
              </div>
              <p className="mkt-section__lead mkt-section__lead--narrow">
                One path, built in clear phases. Each step becomes real before the next one starts.
              </p>
            </div>

            <ol className="mkt-flow">
              {workflow.map((item, index) => (
                <li key={item.step} className={`mkt-flow__step is-${item.state}`}>
                  <div className="mkt-flow__top">
                    <span className="mkt-flow__index mono">{String(index + 1).padStart(2, '0')}</span>
                    <span className={`mkt-flow__tag mkt-flow__tag--${item.state}`}>{item.note}</span>
                  </div>
                  <h3>{item.step}</h3>
                  <p>{item.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Status */}
        <section className="mkt-section" id="status">
          <div className="mkt-container mkt-status">
            <div className="mkt-status__intro">
              <span className="eyebrow">Build status</span>
              <h2 className="mkt-h2">A real foundation, phase by phase.</h2>
              <p className="mkt-section__lead">
                Accounts, onboarding, projects, teams, team invitations and project tasks work today. We list exactly
                what is live and what comes next, so nothing on screen pretends to be finished.
              </p>
              <Link to="/signup" className={buttonClassName('secondary', 'md')}>
                Create an account
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>

            <div className="mkt-status__lists">
              <div className="mkt-status__col">
                <h3>
                  <span className="mkt-status__mark mkt-status__mark--done" aria-hidden="true">
                    <Check size={13} />
                  </span>
                  Working in this build
                </h3>
                <ul>
                  {available.map((item) => (
                    <li key={item}>
                      <Check size={15} aria-hidden="true" />
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="mkt-status__col">
                <h3>
                  <span className="mkt-status__mark" aria-hidden="true">
                    <CircleDashed size={13} />
                  </span>
                  Later phases
                </h3>
                <ul className="mkt-status__planned">
                  {planned.map((item) => (
                    <li key={item}>
                      <CircleDashed size={15} aria-hidden="true" />
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* Closing call to action */}
        <section className="mkt-cta">
          <div className="mkt-container">
            <div className="mkt-cta__panel">
              <div>
                <h2 className="mkt-h2">Start with a project.</h2>
                <p>Create an account, name a project, and invite someone when it makes sense.</p>
              </div>
              <div className="mkt-cta__actions">
                <Link to="/signup" className={buttonClassName('primary', 'lg')}>
                  Create an account
                  <ArrowRight size={16} aria-hidden="true" />
                </Link>
                <Link to="/signin" className={buttonClassName('ghost', 'lg')}>
                  Sign in
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <MarketingFooter />
    </div>
  );
}
