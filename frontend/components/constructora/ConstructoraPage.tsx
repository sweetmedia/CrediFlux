import type { ReactNode } from 'react';
import NotFound from '@/app/not-found';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useModulesState } from '@/lib/modules';
import { useCan } from '@/lib/permissions';

interface ConstructoraPageProps {
  /** Código de permiso para ver la página (`constructora.sales.view`). */
  permission: string;
  eyebrow?: string;
  title: ReactNode;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}

/**
 * Marco de toda página del módulo. Sin el módulo en el tenant es «No encontrado» y no monta a los hijos, así que no llaman a la API (con una sesión vieja sin `modules` muestra «Cargando» hasta que el refresh del tenant termina); con el módulo
 * pero sin el permiso muestra un aviso (no redirige); si no, el marco `cf-root` con la cabecera.
 */
export function ConstructoraPage({ permission, eyebrow, title, description, actions, children }: ConstructoraPageProps) {
  const { modules, pending } = useModulesState();
  const can = useCan();

  // Sesión vieja sin `modules`: se espera al refresh antes de decidir (ni «No encontrado» ni hijos).
  if (pending) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <p role="status" aria-busy="true">Cargando…</p>
      </main>
    );
  }

  if (!modules.includes('constructora')) return <NotFound />;

  if (!can(permission)) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <Alert>
          <AlertDescription>No tienes permiso para ver esta sección.</AlertDescription>
        </Alert>
      </main>
    );
  }

  return (
    // El mismo lienzo que el resto de la app (`cf-screen`: fondo crema con trama) y su ancho máximo.
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto min-w-0 max-w-[1400px]">
        <header className="cf-page-header flex-wrap max-sm:items-start">
          <div>
            {eyebrow && <div className="cf-page-header__eyebrow">{eyebrow}</div>}
            <h1 className="cf-page-header__title">{title}</h1>
            {description && <p className="cf-page-header__desc">{description}</p>}
          </div>
          {actions && <div className="cf-page-header__actions max-w-full flex-wrap">{actions}</div>}
        </header>
        {children}
      </div>
    </main>
  );
}
