import type { ReactNode } from 'react';
import './page.css';

interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
}

/** Shared page heading for signed-in screens. */
export function PageHeader({ title, description, actions, meta }: PageHeaderProps) {
  return (
    <header className="page-head">
      <div className="page-head__text">
        {meta && <div className="page-head__meta">{meta}</div>}
        <h1 className="page-head__title">{title}</h1>
        {description && <p className="page-head__desc">{description}</p>}
      </div>
      {actions && <div className="page-head__actions">{actions}</div>}
    </header>
  );
}
