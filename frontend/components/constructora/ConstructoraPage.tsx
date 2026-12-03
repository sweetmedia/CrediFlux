import type { ReactNode } from 'react';
import NotFound from '@/app/not-found';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useModules } from '@/lib/modules';
import { useCan } from '@/lib/permissions';

interface ConstructoraPageProps {
  /** Código de permiso para ver la página (`constructora.sales.view`). */
  permission: string;
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}

/**
 * Marco de toda página del módulo. Sin el módulo en el tenant (o con la sesión vieja sin
 * `modules`) es «No encontrado» y no monta a los hijos, así que no llaman a la API; con el módulo
 * pero sin el permiso muestra un aviso (no redirige); si no, el marco `cf-root` con la cabecera.
 */
export function ConstructoraPage({ permission, eyebrow, title, description, actions, children }: ConstructoraPageProps) {
  const modules = useModules();
  const can = useCan();

  if (!modules.includes('constructora')) return <NotFound />;

  if (!can(permission)) {
    return (
      <div className="cf-root p-6">
        <Alert>
          <AlertDescription>No tienes permiso para ver esta sección.</AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="cf-root">
      <header className="cf-page-header">
        <div>
          {eyebrow && <div className="cf-page-header__eyebrow">{eyebrow}</div>}
          <h1 className="cf-page-header__title">{title}</h1>
          {description && <p className="cf-page-header__desc">{description}</p>}
        </div>
        {actions && <div className="cf-page-header__actions">{actions}</div>}
      </header>
      {children}
    </div>
  );
}
