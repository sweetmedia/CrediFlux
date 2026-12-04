import type { ReactNode } from 'react';

interface PageHeaderProps {
  eyebrow?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ eyebrow, title, subtitle, actions }: PageHeaderProps) {
  return (
    <header className="cf-page-header">
      <div>
        {eyebrow ? <div className="cf-page-header__eyebrow">{eyebrow}</div> : null}
        <h1 className="cf-page-header__title">{title}</h1>
        {subtitle ? <p className="cf-page-header__desc">{subtitle}</p> : null}
      </div>
      {actions ? <div className="cf-page-header__actions">{actions}</div> : null}
    </header>
  );
}
