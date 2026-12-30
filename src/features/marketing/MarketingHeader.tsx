import { Link } from 'react-router-dom';
import { Logo, buttonClassName } from '@/components/ui';

const sections = [
  { href: '#approach', label: 'Approach' },
  { href: '#workflow', label: 'Workflow' },
  { href: '#status', label: 'Status' },
];

export function MarketingHeader() {
  return (
    <header className="mkt-header">
      <div className="mkt-header__inner">
        <Link to="/" aria-label="Tandem home" className="mkt-header__brand">
          <Logo />
        </Link>

        <nav className="mkt-header__nav" aria-label="Page sections">
          {sections.map((item) => (
            <a key={item.href} href={item.href}>
              {item.label}
            </a>
          ))}
        </nav>

        <div className="mkt-header__actions">
          <Link to="/signin" className={buttonClassName('ghost', 'sm')}>
            Sign in
          </Link>
          <Link to="/signup" className={buttonClassName('primary', 'sm')}>
            Start building
          </Link>
        </div>
      </div>
    </header>
  );
}

export function MarketingFooter() {
  return (
    <footer className="mkt-footer">
      <div className="mkt-footer__inner">
        <div className="mkt-footer__brand">
          <Logo size="sm" />
          <p>Build together without the complexity.</p>
        </div>
        <div className="mkt-footer__cols">
          <div>
            <p className="mkt-footer__heading">Product</p>
            <ul>
              <li>
                <a href="#approach">Approach</a>
              </li>
              <li>
                <a href="#workflow">Workflow</a>
              </li>
              <li>
                <a href="#status">Status</a>
              </li>
            </ul>
          </div>
          <div>
            <p className="mkt-footer__heading">Get started</p>
            <ul>
              <li>
                <Link to="/signup">Create an account</Link>
              </li>
              <li>
                <Link to="/signin">Sign in</Link>
              </li>
            </ul>
          </div>
        </div>
      </div>
      <div className="mkt-footer__base">
        <span>© {new Date().getFullYear()} Tandem.</span>
        <span>Accounts, projects, teams, tasks, invitations and the file editor are live. Live collaboration is not included yet.</span>
      </div>
    </footer>
  );
}
