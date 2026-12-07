import { FieldRow } from '@/components/constructora/FieldRow';
import { useProjects } from '@/hooks/useConstructora';
import { forbiddenMessage } from '@/lib/constructora/errors';
import { currencySymbol } from '@/lib/constructora/money';

interface ProjectSelectProps {
  value: string;
  onChange: (projectId: string) => void;
  id?: string;
  label?: string;
  /** Para filtrar: la opción vacía dice esto («Todos los proyectos») y también salen los cerrados. */
  allLabel?: string;
}

/** Proyectos del tenant con su moneda («Residencial Gabriel III · US$»). */
export function ProjectSelect({ value, onChange, id = 'sale-project', label = 'Proyecto', allLabel }: ProjectSelectProps) {
  const query = useProjects({ page_size: 500 });
  const projects = (query.data?.results ?? []).filter((p) => allLabel !== undefined || p.status !== 'cerrado' || p.id === value);
  return (
    <FieldRow id={id} label={label} error={query.error ? (forbiddenMessage(query.error, 'constructora.projects.view', 'los proyectos') ?? 'No se pudieron cargar los proyectos.') : undefined}>
      {(p) => (
        <select {...p} className="cf-select-line" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{allLabel ?? 'Elige un proyecto'}</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>{project.name} · {currencySymbol(project.currency)}</option>
          ))}
        </select>
      )}
    </FieldRow>
  );
}
