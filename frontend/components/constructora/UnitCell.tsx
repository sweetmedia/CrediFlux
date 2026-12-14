import Link from '@/lib/navigation/link';
import { useCan } from '@/lib/permissions';

/** Dónde se abre una unidad: la página de su proyecto con su ficha desplegada. */
export const unitHref = (project: string, unit: string) =>
  `/constructora/projects/${encodeURIComponent(project)}?unit=${encodeURIComponent(unit)}`;

interface UnitCellProps {
  project: string;
  projectName: string;
  unit?: string | null;
  unitLabel?: string | null;
}

/**
 * Celda «Proyecto / unidad» de las tablas: el proyecto arriba y la unidad debajo, cada uno con
 * enlace a su detalle (sólo texto para quien no ve proyectos).
 */
export function UnitCell({ project, projectName, unit, unitLabel }: UnitCellProps) {
  const linked = useCan()('constructora.projects.view');
  return (
    <div className="min-w-0">
      {linked ? (
        <Link href={`/constructora/projects/${encodeURIComponent(project)}`} className="block font-medium text-forest-900 hover:underline">{projectName}</Link>
      ) : (
        <span className="block font-medium text-forest-900">{projectName}</span>
      )}
      {unitLabel ? (
        linked && unit ? (
          <Link href={unitHref(project, unit)} className="cf-table__sub hover:underline">{unitLabel}</Link>
        ) : (
          <span className="cf-table__sub">{unitLabel}</span>
        )
      ) : null}
    </div>
  );
}
