import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MapPin, CalendarDays } from 'lucide-react';
import { useSearchParams } from '@/lib/navigation';
import { useConfig } from '@/lib/contexts/ConfigContext';
import { publicAPI, PublicApiError, type PublicProject, type PublicUnit } from '@/lib/api/constructora-public';
import { INVALID_LINK, isPublicKeyShape, rateLimitedMessage } from '@/lib/constructora/public-messages';
import { formatMonthYear } from '@/lib/constructora/dates';
import { currencySymbol } from '@/lib/constructora/money';
import { InquiryForm } from '@/components/constructora/public/InquiryForm';
import { PhotoCarousel } from '@/components/constructora/public/PhotoCarousel';
import { PublicUnitMap } from '@/components/constructora/public/PublicUnitMap';
import { UnitDetail } from '@/components/constructora/public/UnitDetail';

/**
 * Página pública de disponibilidad (`/disponibilidad?key=pk_live_…&project=GAB3`).
 *
 * Sin sesión ni menú, y sin `useAuth`: una persona del equipo con sesión abierta ve lo mismo que
 * el público. Sólo habla con la API pública (`lib/api/constructora-public`), con la clave del
 * enlace; la clave no se muestra, no se registra y no va a ningún otro sitio.
 */

const PUBLIC_QUERY = { retry: false, staleTime: 5 * 60_000, refetchOnWindowFocus: true } as const;

/** Mensaje de un fallo de la API; `notFound` es lo que significa un 404 en ese punto. */
function errorMessage(error: unknown, notFound: string): string {
  const status = error instanceof PublicApiError ? error.status : 0;
  if (status === 401) return INVALID_LINK;
  if (status === 429) return rateLimitedMessage(error instanceof PublicApiError ? error.retryAfter : null);
  if (status === 0) return 'No se pudo conectar. Revise su conexión e intente de nuevo.';
  if (status === 404) return notFound;
  return 'No se pudo cargar la disponibilidad. Intente de nuevo en unos minutos.';
}

/** Un fallo de red o de servidor se puede reintentar; los demás (clave, 404, 429) no. */
const canRetry = (error: unknown) => !(error instanceof PublicApiError) || error.status === 0 || error.status >= 500;

function Notice({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return (
    <div className="cf-empty" role="alert">
      <p className="cf-empty__title">{children}</p>
      {onRetry && (
        <div className="cf-empty__actions">
          <button type="button" className="cf-btn cf-btn--secondary" onClick={onRetry}>Reintentar</button>
        </div>
      )}
    </div>
  );
}

function ProjectView({ apiKey, project }: { apiKey: string; project: PublicProject }) {
  const [selected, setSelected] = useState<PublicUnit | null>(null);
  const units = useQuery({
    queryKey: ['constructora-public', 'units', apiKey, project.code],
    queryFn: () => publicAPI.units(apiKey, project.code),
    ...PUBLIC_QUERY,
  });
  const current = units.data?.project ?? project;
  const photos = current.photos.length > 0 ? current.photos : current.photo_url ? [current.photo_url] : [];
  const selectedUnit = useMemo(
    () => units.data?.units.find((u) => u.id === selected?.id && u.status === 'disponible') ?? null,
    [units.data, selected],
  );

  return (
    <div>
      <div className="mb-6">
        <div className="cf-eyebrow">Disponibilidad en vivo</div>
        <h1 className="mt-1 font-display text-[30px] font-black leading-[1.05] tracking-tight text-forest-900 sm:text-[40px]">{current.name}</h1>
        <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[14px] text-sage-600">
          {current.location && <span className="inline-flex items-center gap-1.5"><MapPin className="h-4 w-4" aria-hidden="true" />{current.location}</span>}
          {current.delivery_date && <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-4 w-4" aria-hidden="true" />Entrega: {formatMonthYear(current.delivery_date)}</span>}
          <span>{current.units_available} de {current.units_total} disponibles</span>
        </p>
      </div>

      {photos.length > 0 && <div className="mb-8"><PhotoCarousel key={current.code} photos={photos} projectName={current.name} /></div>}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section aria-label="Mapa de unidades" className="min-w-0">
          <div className="mb-4 flex flex-wrap items-center gap-5 text-[12px]">
            <span className="inline-flex items-center gap-1.5"><i className="inline-block h-3 w-3 rounded-sm border border-forest-900/30 bg-white" />Disponible</span>
            <span className="inline-flex items-center gap-1.5"><i className="inline-block h-3 w-3 rounded-sm bg-forest-900/10" />No disponible</span>
          </div>
          {units.isPending && <p role="status" className="text-[13px] text-sage-600">Cargando unidades…</p>}
          {units.isError && (
            <Notice onRetry={canRetry(units.error) ? () => void units.refetch() : undefined}>{errorMessage(units.error, 'Proyecto no disponible')}</Notice>
          )}
          {units.data && (
            <>
              <PublicUnitMap units={units.data.units} selectedId={selectedUnit?.id ?? null} onSelect={setSelected} />
              {units.data.units.some((u) => u.price !== null) && (
                <p className="mt-3 text-[12px] text-sage-600">
                  Precios en {currencySymbol(units.data.project.currency)}, en miles (138.9k = {currencySymbol(units.data.project.currency)} 138,900). Toque una unidad disponible para ver el detalle.
                </p>
              )}
            </>
          )}
        </section>

        <aside className="space-y-6">
          {selectedUnit && <UnitDetail unit={selectedUnit} />}
          <InquiryForm
            apiKey={apiKey}
            projectCode={project.code}
            unitId={selectedUnit?.id ?? null}
            unitLabel={selectedUnit ? `${selectedUnit.building} · ${selectedUnit.number}` : null}
          />
        </aside>
      </div>
    </div>
  );
}

export default function DisponibilidadPage() {
  const params = useSearchParams();
  const { config, isLoading: configLoading, isDefault } = useConfig();
  const rawKey = (params.get('key') ?? '').trim();
  // Una clave con otra forma no puede ser válida: ni se pide (y `fetch` rechazaría cabeceras no Latin-1).
  const apiKey = isPublicKeyShape(rawKey) ? rawKey : '';
  // Si /api/config/ falló, el nombre de la empresa es el de CrediFlux por omisión: no se muestra como si fuera suya.
  const company = !configLoading && !isDefault ? config.company_name : '';
  const wanted = (params.get('project') ?? '').trim().toUpperCase();
  const [chosen, setChosen] = useState<string | null>(null);

  const projects = useQuery({
    queryKey: ['constructora-public', 'projects', apiKey],
    queryFn: () => publicAPI.projects(apiKey),
    enabled: apiKey !== '',
    ...PUBLIC_QUERY,
  });

  const list = projects.data ?? [];
  const code = (chosen ?? (wanted || list[0]?.code || '')).toUpperCase();
  const project = list.find((p) => p.code.toUpperCase() === code) ?? null;

  let body: ReactNode;
  if (apiKey === '') body = <Notice>{INVALID_LINK}</Notice>;
  else if (projects.isPending) body = <p role="status" className="text-[13px] text-sage-600">Cargando disponibilidad…</p>;
  else if (projects.isError) body = <Notice onRetry={canRetry(projects.error) ? () => void projects.refetch() : undefined}>{errorMessage(projects.error, 'La disponibilidad no está disponible por ahora.')}</Notice>;
  else if (list.length === 0) body = <Notice>No hay proyectos en venta por ahora.</Notice>;
  else if (!project) body = <Notice>Proyecto no disponible</Notice>;
  else {
    body = (
      <>
        {list.length > 1 && (
          <div className="mb-6 flex flex-wrap gap-2" role="group" aria-label="Proyectos en venta">
            {list.map((p) => (
              <button
                key={p.code}
                type="button"
                aria-pressed={p.code === project.code}
                onClick={() => setChosen(p.code)}
                className={`cf-filter ${p.code === project.code ? 'active' : ''}`}
              >
                {p.name} · {p.units_available} {p.units_available === 1 ? 'disponible' : 'disponibles'}
              </button>
            ))}
          </div>
        )}
        <ProjectView key={project.code} apiKey={apiKey} project={project} />
      </>
    );
  }

  // La URL lleva la clave: la página no se indexa. Título propio mientras está montada.
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
  const titleName = project?.name || company;
  useEffect(() => {
    const previous = document.title;
    document.title = titleName ? `Disponibilidad — ${titleName}` : 'Disponibilidad';
    return () => { document.title = previous; };
  }, [titleName]);

  return (
    <div className="cf-root min-h-[100dvh]">
      <header className="border-b border-forest-900/10 bg-white">
        <div className="mx-auto flex h-14 max-w-[1180px] items-center px-4 sm:px-8">
          <span className="font-display text-[17px] font-semibold text-forest-900">{company}</span>
        </div>
      </header>
      <main className="mx-auto max-w-[1180px] px-4 py-8 sm:px-8 sm:py-10">{body}</main>
      <footer className="border-t border-forest-900/10 px-4 py-6 text-center text-[11px] text-sage-600">
        {company ? `${company} · ` : ''}disponibilidad generada por CrediFlux
      </footer>
    </div>
  );
}
