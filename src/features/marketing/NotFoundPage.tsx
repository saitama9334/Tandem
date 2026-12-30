import { Link } from 'react-router-dom';
import { buttonClassName, Logo } from '@/components/ui';
import './marketing.css';

export function NotFoundPage() {
  return (
    <div className="mkt-simple">
      <Link to="/" aria-label="Tandem home">
        <Logo />
      </Link>
      <p className="mkt-simple__code mono">404</p>
      <h1>This page does not exist.</h1>
      <p className="muted">Check the address, or go back to a page that is part of this build.</p>
      <div className="mkt-simple__actions">
        <Link to="/" className={buttonClassName('primary', 'md')}>
          Back to home
        </Link>
        <Link to="/app" className={buttonClassName('secondary', 'md')}>
          Open the workspace
        </Link>
      </div>
    </div>
  );
}
