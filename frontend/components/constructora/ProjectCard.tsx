import { MoneyText } from '@/components/constructora/MoneyText';
import Image from '@/components/ui/image';
import Link from '@/lib/navigation/link';
import { PROJECT_STATUS_LABELS, labelOf } from '@/lib/constructora/labels';
import { formatMonthYear } from '@/lib/constructora/dates';
import type { Project, ProjectSummary } from '@/types/constructora';

const BADGE: Record<string, string> = { en_venta: 'activo', planificado: 'pendiente', cerrado: 'inactivo' };

const pct = (part: number, total: number) => (total > 0 ? (part / total) * 100 : 0);

interface ProjectCardProps {
  project: Project;
  summary: ProjectSummary | undefined;
  canSales: boolean;
  canCreateSale: boolean;
}

function Stat({ label, tone, children, sub }: { label: string; tone?: 'overdue'; children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div>
      <dt className="font-mono text-[10px] uppercase tracking-widest text-sage-600">{label}</dt>
      <dd className={`mt-1.5 text-[15px] font-medium ${tone === 'overdue' ? 'text-flame-700' : 'text-forest-900'}`}>{children}</dd>
      {sub && <dd className="mt-0.5 whitespace-nowrap text-[12px] text-sage-600">{sub}</dd>}
    </div>
  );
}

/** Tarjeta de un proyecto: foto, barra de unidades, cifras (las de ventas sólo con `sales.view`) y accesos. */
export function ProjectCard({ project, summary, canSales, canCreateSale }: ProjectCardProps) {
  const units = summary?.units ?? { total: 0, disponible: 0, bloqueada: 0, vendida: 0 };
  const href = `/constructora/projects/${project.id}`;
  const showSales = canSales && !!summary && summary.sold_amount !== null;

  return (
    <article className="flex flex-col rounded border border-forest-900/10 bg-white">
      <div className="flex flex-1 flex-col gap-4 p-4 sm:flex-row sm:gap-6 sm:p-6">
        {project.photo ? (
          <Image src={project.photo} alt="" className="h-[132px] w-full shrink-0 rounded object-cover sm:w-[176px]" />
        ) : (
          <div className="h-[132px] w-full shrink-0 rounded bg-forest-900/10 sm:w-[176px]" aria-hidden="true" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="font-display text-[20px] font-semibold leading-tight text-forest-900">
                <Link href={href} className="hover:underline">{project.name}</Link>
              </h3>
              <p className="mt-1 text-[13px] text-sage-600">
                {[project.location, `${units.total} ${units.total === 1 ? 'unidad' : 'unidades'}`].filter(Boolean).join(' · ')}
              </p>
            </div>
            <span className={`cf-badge cf-badge--${BADGE[project.status] ?? 'inactivo'} whitespace-nowrap`}>
              {labelOf(PROJECT_STATUS_LABELS, project.status)}
            </span>
          </div>
          <div className="mt-5 flex items-baseline justify-between">
            <span className="text-[13px] text-forest-900">
              <span className="cf-mono text-[17px] font-medium">{units.vendida}</span> de <span className="cf-mono">{units.total}</span> vendidas
            </span>
            <span className="cf-mono text-[13px] text-sage-600">{Math.round(pct(units.vendida, units.total))} %</span>
          </div>
          <div
            className="mt-2 flex h-2.5 overflow-hidden rounded-sm bg-forest-900/10"
            role="img"
            aria-label={`${units.vendida} vendidas, ${units.bloqueada} bloqueadas, ${units.disponible} disponibles`}
          >
            <i className="block h-full bg-forest-700" style={{ width: `${pct(units.vendida, units.total)}%` }} />
            <i className="block h-full bg-sun-400" style={{ width: `${pct(units.bloqueada, units.total)}%` }} />
          </div>
          <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 whitespace-nowrap text-[12px] text-sage-600">
            <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-forest-700" /><span className="cf-mono text-forest-900">{units.vendida}</span> vendidas</span>
            <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-sun-400" /><span className="cf-mono text-forest-900">{units.bloqueada}</span> bloqueadas</span>
            <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm border border-forest-900/25 bg-white" /><span className="cf-mono text-forest-900">{units.disponible}</span> disponibles</span>
          </div>
        </div>
      </div>

      {/* Desde xl las tarjetas van de dos en dos y cuatro montos en RD$ no caben en una fila: 2 × 2. */}
      <dl className="grid grid-cols-2 gap-6 border-t border-forest-900/[0.06] px-6 py-5 sm:grid-cols-4 xl:grid-cols-2">
        {showSales && (
          <>
            <Stat
              label="Vendido"
              sub={summary.min_available_price ? <>desde <MoneyText amount={summary.min_available_price} currency={project.currency} /></> : undefined}
            >
              <MoneyText amount={summary.sold_amount} currency={project.currency} />
            </Stat>
            <Stat label="Por cobrar" sub="del inicial">
              <MoneyText amount={summary.receivable} currency={project.currency} />
            </Stat>
            <Stat
              label="Atrasado"
              tone="overdue"
              sub={`${summary.overdue_count ?? 0} ${summary.overdue_count === 1 ? 'cuota' : 'cuotas'}`}
            >
              <MoneyText amount={summary.overdue_amount} currency={project.currency} />
            </Stat>
          </>
        )}
        <Stat label="Entrega">{project.delivery_date ? <span className="cf-mono">{formatMonthYear(project.delivery_date)}</span> : '—'}</Stat>
      </dl>

      <div className="flex items-center justify-between gap-3 border-t border-forest-900/[0.06] px-6 py-3">
        <Link href={href} className="cf-btn cf-btn--ghost cf-btn--sm">Ver unidades</Link>
        <div className="flex gap-2">
          {canSales && (
            <Link href={`/constructora/sales?project=${project.id}`} className="cf-btn cf-btn--ghost cf-btn--sm">Ventas</Link>
          )}
          {canCreateSale && (
            <Link href={`/constructora/sales/new?project=${project.id}`} className="cf-btn cf-btn--secondary cf-btn--sm">Nueva venta</Link>
          )}
        </div>
      </div>
    </article>
  );
}
