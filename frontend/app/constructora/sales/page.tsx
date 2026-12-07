import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { KpiStrip, type KpiItem } from '@/components/constructora/KpiStrip';
import { SaleDraftsBlock } from '@/components/constructora/SaleDraftsBlock';
import { SalesTable } from '@/components/constructora/SalesTable';
import { useProjects, useSales } from '@/hooks/useConstructora';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { constructoraAPI } from '@/lib/api/constructora';
import { downloadFile } from '@/lib/api/download';
import { localIsoDate } from '@/lib/constructora/dates';
import { constructoraError } from '@/lib/constructora/errors';
import { SALE_STATUS_LABELS } from '@/lib/constructora/labels';
import { fromCents, toCents } from '@/lib/constructora/money';
import { useCan } from '@/lib/permissions';
import { useSearchParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import type { Currency, Sale, SaleStatus, SalesListParams } from '@/types/constructora';

const TABS: ('' | SaleStatus)[] = ['', 'separada', 'activa', 'inicial_saldado', 'entregada', 'cancelada'];
const OPEN: SaleStatus[] = ['separada', 'activa', 'inicial_saldado'];
const CURRENCIES: Currency[] = ['USD', 'DOP'];

/** Cifras de la lista, un renglón por moneda (nunca se mezclan US$ y RD$). */
function kpisOf(sales: Sale[], plus: string): KpiItem[] {
  const partialHint = plus ? `parcial · de las ${sales.length} mostradas` : null;
  const present = CURRENCIES.filter((c) => sales.some((s) => s.currency === c));
  const several = present.length > 1;
  const active = sales.filter((s) => s.status === 'activa' || s.status === 'inicial_saldado').length;
  const held = sales.filter((s) => s.status === 'separada').length;
  const items: KpiItem[] = [{ label: 'Ventas activas', value: `${active}${plus}`, hint: 'con la separación cobrada' }];
  for (const currency of present) {
    const mine = sales.filter((s) => s.currency === currency);
    const sum = (pick: (s: Sale) => string, rows = mine) => fromCents(rows.reduce((t, s) => t + toCents(pick(s)), 0));
    const late = mine.filter((s) => s.overdue_count > 0);
    const suffix = several ? ` · ${currency === 'USD' ? 'US$' : 'RD$'}` : '';
    items.push(
      { label: `Por cobrar${suffix}`, value: sum((s) => s.pending_total, mine.filter((s) => OPEN.includes(s.status))), currency, hint: partialHint ?? 'del inicial, sin la entrega' },
      {
        label: `Atrasado${suffix}`,
        value: sum((s) => s.overdue_amount),
        currency,
        tone: late.length > 0 ? 'overdue' : undefined,
        hint: partialHint ?? `${late.length} ${late.length === 1 ? 'venta' : 'ventas'}`,
      },
    );
  }
  items.push({ label: 'Separadas por confirmar', value: `${held}${plus}`, hint: 'esperan la separación o el depósito' });
  return items;
}

function SalesContent({ canCreate }: { canCreate: boolean }) {
  const params = useSearchParams();
  const [project, setProject] = useState(params.get('project') ?? '');
  const [status, setStatus] = useState<'' | SaleStatus>('');
  const [holdExpired, setHoldExpired] = useState(false);
  const [search, setSearch] = useState('');
  const [exporting, setExporting] = useState(false);

  const term = useDebouncedValue(search.trim(), 300);
  const projectsQ = useProjects({ page_size: 500 });
  // Filtros de proyecto y búsqueda al servidor. Sin filtro de estado salen las cifras y los contadores.
  const base: SalesListParams = {
    page_size: 500,
    ...(project ? { unit__building__project: project } : {}),
    ...(term ? { search: term } : {}),
  };
  const filters: SalesListParams = { ...base, ...(status ? { status } : {}), ...(holdExpired ? { hold: 'expired' as const } : {}) };
  const narrowed = status !== '' || holdExpired;
  const baseQ = useSales(base, { keepPrevious: true });
  const narrowQ = useSales(filters, { enabled: narrowed, keepPrevious: true });
  const tableQ = narrowed ? narrowQ : baseQ;

  const all = baseQ.data?.results ?? [];
  const partial = !!baseQ.data && baseQ.data.count > all.length;
  const plus = partial ? '+' : '';
  const kpis = useMemo(() => kpisOf(all, plus), [all, plus]);
  // Un solo «ahora» por carga de datos (los «hace N» de los borradores y el atraso de la fecha).
  const now = useMemo(() => Date.now(), [baseQ.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/purity
  const today = localIsoDate(now);

  const rows = tableQ.data?.results ?? [];
  const total = tableQ.data?.count ?? 0;

  async function exportCsv() {
    setExporting(true);
    try {
      const { page_size: _pageSize, ...query } = filters;
      await downloadFile(constructoraAPI.salesExportUrl(), query as Record<string, string>, 'ventas.csv');
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo exportar las ventas.'));
    } finally {
      setExporting(false);
    }
  }

  const projects = projectsQ.data?.results ?? [];
  const error = baseQ.error ?? (narrowed ? narrowQ.error : null);

  return (
    <>
      <div data-testid="kpis">
        <KpiStrip items={kpis} />
        {partial && (
          <p className="mt-3 text-[12px] text-sage-600">
            Las cifras y los contadores son sobre las {all.length} más recientes de {baseQ.data!.count}: no son totales, el «+» y «parcial» marcan que hay más.
          </p>
        )}
      </div>

      <section className="mt-10" aria-labelledby="vt-t">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="vt-t" className="cf-sec__title" style={{ fontSize: 18 }}>Ventas</h2>
            <button type="button" className={`cf-filter${project === '' ? ' active' : ''}`} aria-pressed={project === ''} onClick={() => setProject('')}>Todos los proyectos</button>
            {projects.map((p) => (
              <button key={p.id} type="button" className={`cf-filter${project === p.id ? ' active' : ''}`} aria-pressed={project === p.id} onClick={() => setProject(p.id)}>{p.name}</button>
            ))}
            <button type="button" className={`cf-filter${holdExpired ? ' active' : ''}`} aria-pressed={holdExpired} onClick={() => setHoldExpired((v) => !v)}>Bloqueos vencidos</button>
          </div>
          <div className="cf-tabs cf-tabs--line" role="tablist" aria-label="Estado de la venta">
            {TABS.map((t) => (
              <button key={t || 'todas'} type="button" role="tab" aria-selected={status === t} className={`cf-tab${status === t ? ' active' : ''}`} onClick={() => setStatus(t)}>
                {t ? SALE_STATUS_LABELS[t] : 'Todas'}{' '}
                <span className="cf-tab__count">{t ? all.filter((s) => s.status === t).length : all.length}{plus}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="mb-4 flex flex-wrap items-center gap-3">
          <input
            type="search"
            aria-label="Buscar venta"
            placeholder="Buscar por número, comprador o documento"
            className="cf-input max-w-sm"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button type="button" className="cf-btn cf-btn--secondary" onClick={exportCsv} disabled={exporting}>Exportar</button>
        </div>

        {error ? (
          <Alert variant="destructive"><AlertDescription>{constructoraError(error, 'No se pudieron cargar las ventas.')}</AlertDescription></Alert>
        ) : tableQ.isLoading ? (
          <p role="status" aria-busy="true">Cargando…</p>
        ) : (
          <>
            {total > rows.length && <p className="mb-3 text-[12px] text-sage-600">Mostrando {rows.length} de {total} — filtra para ver el resto</p>}
            <div className="rounded border border-forest-900/10 bg-white" role="tabpanel">
              <SalesTable sales={rows} today={today} />
            </div>
          </>
        )}
        <p className="mt-3 text-[12px] text-sage-600">Atrasado no genera mora: sólo avisa. «Por cobrar» es lo que falta del inicial; el saldo a la entrega no cuenta.</p>
      </section>

      {canCreate && <SaleDraftsBlock now={now} />}

    </>
  );
}

export default function SalesPage() {
  const can = useCan();
  const canCreate = can('constructora.sales.create');
  return (
    <ConstructoraPage
      permission="constructora.sales.view"
      eyebrow="Constructora — ventas de todos los proyectos"
      title="Ventas"
      description="Una venta = una unidad vendida a un comprador con su plan del inicial. Atrasado no genera mora: sólo avisa y aparece aquí."
      actions={
        canCreate ? (
          <Link href="/constructora/sales/new" className="cf-btn cf-btn--primary">Nueva venta</Link>
        ) : undefined
      }
    >
      <SalesContent canCreate={canCreate} />
    </ConstructoraPage>
  );
}
