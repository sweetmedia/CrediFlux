import { useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DataTable } from '@/components/ui/data-table';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { KpiStrip, type KpiItem } from '@/components/constructora/KpiStrip';
import { MoneyText } from '@/components/constructora/MoneyText';
import { ProjectGallery } from '@/components/constructora/ProjectGallery';
import { ProjectInventory } from '@/components/constructora/ProjectInventory';
import { StatusBadge } from '@/components/constructora/StatusBadge';
import { UnitMap } from '@/components/constructora/UnitMap';
import { UnitPanel } from '@/components/constructora/UnitPanel';
import {
  useBuildings, useProject, useProjectUnits, useProjectsSummary, useUnitTypes,
} from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import { PROJECT_STATUS_LABELS, UNIT_STATUS_LABELS } from '@/lib/constructora/labels';
import { formatMoneyIn, fromCents, toCents } from '@/lib/constructora/money';
import { useModulesState } from '@/lib/modules';
import { useParams, useRouter, useSearchParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { useCan } from '@/lib/permissions';
import type { Currency, Project, Unit, UnitStatus } from '@/types/constructora';

type StatusFilter = UnitStatus | 'todas';
const STATUS_FILTERS: StatusFilter[] = ['todas', 'disponible', 'bloqueada', 'vendida'];
const TABLE_TABS: { key: StatusFilter; label: string }[] = [
  { key: 'disponible', label: 'Disponibles' },
  { key: 'bloqueada', label: 'Bloqueadas' },
  { key: 'vendida', label: 'Vendidas' },
  { key: 'todas', label: 'Todas' },
];

const count = (units: Unit[], status: UnitStatus) => units.filter((u) => u.status === status).length;

/** Inicial de una unidad: precio de lista × % por defecto, en centavos enteros (medio hacia arriba). */
function initialAmount(price: string, pct: string): string {
  return fromCents(Math.round((toCents(price) * toCents(pct)) / 10000));
}

function ProjectDetail({ project, canManage, canSales, canCreateSale }: {
  project: Project; canManage: boolean; canSales: boolean; canCreateSale: boolean;
}) {
  const [view, setView] = useState<'unidades' | 'inventario'>('unidades');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('todas');
  const [typeFilter, setTypeFilter] = useState<string>('todos');
  const [tableTab, setTableTab] = useState<StatusFilter>('disponible');
  // `?unit=<id>` (enlace desde una venta o una comisión) llega con la ficha de esa unidad abierta.
  const linkedUnit = useSearchParams().get('unit');
  const [selectedId, setSelectedId] = useState<string | null>(linkedUnit);

  const unitsQ = useProjectUnits(project.id);
  const buildingsQ = useBuildings({ project: project.id, page_size: 500 });
  const typesQ = useUnitTypes({ project: project.id, page_size: 500 }, { enabled: canManage });
  const summaryQ = useProjectsSummary({ enabled: canSales });

  const units = unitsQ.data ?? [];
  const buildings = buildingsQ.data?.results ?? [];
  const unitTypes = typesQ.data?.results ?? [];
  const currency: Currency = project.currency;
  const summary = summaryQ.data?.find((r) => r.project === project.id);
  const selected = units.find((u) => u.id === selectedId) ?? null;
  // Al llegar por el enlace, la ficha queda a la vista en cuanto cargan las unidades (una sola vez).
  // El panel se monta después que las unidades: se guarda en estado para esperar a los dos.
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const linkedReady = !!linkedUnit && selected?.id === linkedUnit;
  const scrolled = useRef(false);
  useEffect(() => {
    if (!linkedReady || !panel || scrolled.current) return;
    scrolled.current = true;
    panel.scrollIntoView?.({ block: 'start' });
  }, [linkedReady, panel]);

  const typeOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const u of units) seen.set(u.unit_type, u.unit_type_name);
    return Array.from(seen, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true }));
  }, [units]);

  const mapUnits = useMemo(
    () => units.filter((u) => (statusFilter === 'todas' || u.status === statusFilter) && (typeFilter === 'todos' || u.unit_type === typeFilter)),
    [units, statusFilter, typeFilter],
  );
  const tableUnits = useMemo(() => units.filter((u) => tableTab === 'todas' || u.status === tableTab), [units, tableTab]);

  const kpis = useMemo<KpiItem[]>(() => {
    const total = units.length;
    const sold = count(units, 'vendida');
    const free = units.filter((u) => u.status === 'disponible');
    const minFree = free.length ? fromCents(Math.min(...free.map((u) => toCents(u.list_price)))) : null;
    const byType = typeOptions.map((t) => `${units.filter((u) => u.unit_type === t.id).length} de ${t.name}`);
    const items: KpiItem[] = [
      { label: 'Unidades', value: total, hint: byType.length > 0 && byType.length <= 3 ? byType.join(' · ') : undefined },
      { label: 'Vendidas', value: sold, hint: total ? `${((sold * 1000) / total / 10).toFixed(1)} % del proyecto` : undefined },
      { label: 'Bloqueadas', value: count(units, 'bloqueada'), hint: 'separación por saldar' },
      { label: 'Disponibles', value: free.length, hint: minFree ? `desde ${formatMoneyIn(minFree, currency)}` : undefined },
    ];
    if (canSales && summary?.sold_amount != null) {
      items.push({
        label: 'Vendido', value: summary.sold_amount, currency,
        hint: `${summary.active_sales ?? 0} ${summary.active_sales === 1 ? 'venta activa' : 'ventas activas'}`,
      });
    }
    return items;
  }, [units, typeOptions, canSales, summary, currency]);

  const columns = useMemo<ColumnDef<Unit, any>[]>(
    () => [
      {
        id: 'unit', header: 'Unidad', accessorFn: (u) => `${u.building_name} · ${u.number}`,
        cell: ({ row }) => <span className="block whitespace-nowrap font-medium text-forest-900">{row.original.building_name} · {row.original.number}</span>,
        meta: { type: 'text' },
      },
      {
        id: 'type', header: 'Tipo', accessorFn: (u) => `${u.unit_type_name} · piso ${u.floor}`,
        cell: ({ row }) => <span className="whitespace-nowrap">{row.original.unit_type_name} · piso {row.original.floor}</span>,
        meta: { type: 'text' },
      },
      { id: 'area', header: 'm²', accessorFn: (u) => u.area_m2, cell: ({ row }) => <span className="cf-mono">{row.original.area_m2}</span>, meta: { type: 'num' } },
      {
        id: 'price', header: `Precio ${currency === 'USD' ? 'US$' : 'RD$'}`, accessorFn: (u) => u.list_price,
        cell: ({ row }) => <MoneyText amount={row.original.list_price} currency={currency} />, meta: { type: 'num' },
      },
      {
        id: 'initial', header: `Inicial ${Number(project.default_initial_pct)} %`,
        accessorFn: (u) => initialAmount(u.list_price, project.default_initial_pct),
        cell: ({ row }) => <MoneyText amount={initialAmount(row.original.list_price, project.default_initial_pct)} currency={currency} />,
        meta: { type: 'num' },
      },
      {
        id: 'status', header: 'Estado', accessorFn: (u) => UNIT_STATUS_LABELS[u.status],
        cell: ({ row }) => <StatusBadge kind="unit" value={row.original.status} />, meta: { type: 'text' },
      },
      {
        id: 'actions', header: () => <span className="sr-only">Acciones</span>, meta: { sortable: false },
        cell: ({ row }) => (
          <div className="text-right">
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => setSelectedId(row.original.id)}
              aria-label={`Ver ficha de ${row.original.building_name} · ${row.original.number}`}>
              Ver ficha
            </button>
          </div>
        ),
      },
    ],
    [currency, project.default_initial_pct],
  );

  if (unitsQ.isLoading || buildingsQ.isLoading) return <p role="status" aria-busy="true">Cargando…</p>;
  const error = unitsQ.error ?? buildingsQ.error;
  if (error) {
    return (
      <Alert variant="destructive"><AlertDescription>{constructoraError(error, 'No se pudo cargar el inventario del proyecto.')}</AlertDescription></Alert>
    );
  }

  const tabs = canManage && (
    <div className="cf-tabs cf-tabs--line mb-8" role="tablist" aria-label="Secciones del proyecto">
      {([['unidades', 'Unidades'], ['inventario', 'Inventario']] as const).map(([key, label]) => (
        <button key={key} type="button" role="tab" aria-selected={view === key} className={`cf-tab${view === key ? ' active' : ''}`} onClick={() => setView(key)}>
          {label}
        </button>
      ))}
    </div>
  );

  if (view === 'inventario' && canManage) {
    return (
      <>
        {tabs}
        <ProjectInventory
          projectId={project.id}
          units={units}
          buildings={buildings}
          unitTypes={unitTypes}
          moreBuildings={buildingsQ.data && buildingsQ.data.count > buildings.length ? buildingsQ.data.count : undefined}
          moreTypes={typesQ.data && typesQ.data.count > unitTypes.length ? typesQ.data.count : undefined}
        />
      </>
    );
  }

  return (
    <>
      {tabs}
      <KpiStrip items={kpis} />

      {units.length === 0 ? (
        <div className="cf-empty mt-10">
          <h2 className="cf-empty__title">Este proyecto todavía no tiene unidades</h2>
          <p className="cf-empty__text">
            {canManage ? 'Crea los edificios y tipos en «Inventario» y genera las unidades por piso.' : 'Cuando se cargue el inventario aparecerá aquí.'}
          </p>
          {canManage && <div className="cf-empty__actions"><button type="button" className="cf-btn cf-btn--primary" onClick={() => setView('inventario')}>Ir a Inventario</button></div>}
        </div>
      ) : (
        <div className="mt-10 grid grid-cols-12 gap-y-10 xl:gap-x-10">
          <div className="col-span-12 min-w-0 xl:col-span-9">
            <section aria-labelledby="um-t">
              <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
                <h2 id="um-t" className="cf-sec__title" style={{ fontSize: 18 }}>Mapa de unidades</h2>
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filtros del mapa">
                  {STATUS_FILTERS.map((s) => (
                    <button key={s} type="button" className="cf-filter" aria-pressed={statusFilter === s} onClick={() => setStatusFilter(s)}>
                      {s === 'todas' ? 'Todas' : UNIT_STATUS_LABELS[s]}
                    </button>
                  ))}
                  <span className="text-forest-900/20" aria-hidden="true">|</span>
                  <button type="button" className="cf-filter" aria-pressed={typeFilter === 'todos'} onClick={() => setTypeFilter('todos')}>Todos los tipos</button>
                  {typeOptions.map((t) => (
                    <button key={t.id} type="button" className="cf-filter" aria-pressed={typeFilter === t.id} onClick={() => setTypeFilter(t.id)}>{t.name}</button>
                  ))}
                </div>
              </div>
              {mapUnits.length === 0 ? (
                <p className="py-8 text-center text-[13px] text-sage-600">Ninguna unidad coincide con los filtros.</p>
              ) : (
                <UnitMap units={mapUnits} buildings={buildings} selectedId={selectedId} onSelect={(u) => setSelectedId(u.id)} />
              )}
              <p className="mt-3 text-[12px] text-sage-600">
                P1, P2… = piso. Cada celda dice su estado con texto (Libre, Bloq., Vend.) y el color lo refuerza. Toca una unidad para ver su ficha.
              </p>
            </section>

            <section className="mt-10" aria-labelledby="free-t">
              <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
                <h2 id="free-t" className="cf-sec__title" style={{ fontSize: 18 }}>Unidades</h2>
                <div className="cf-tabs cf-tabs--line" role="tablist" aria-label="Estado de la unidad">
                  {TABLE_TABS.map(({ key, label }) => (
                    <button key={key} type="button" role="tab" aria-selected={tableTab === key} className={`cf-tab${tableTab === key ? ' active' : ''}`} onClick={() => setTableTab(key)}>
                      {label}{' '}
                      <span className="cf-tab__count">{key === 'todas' ? units.length : count(units, key)}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white" role="tabpanel">
                <DataTable
                  columns={columns}
                  data={tableUnits}
                  initialSort={{ id: 'price', desc: false }}
                  empty={<p className="py-4 text-center text-[13px] text-sage-600">No hay unidades en este estado.</p>}
                />
              </div>
            </section>
          </div>

          <aside className="col-span-12 min-w-0 space-y-6 xl:sticky xl:top-20 xl:col-span-3 xl:max-h-[calc(100vh-6rem)] xl:self-start xl:overflow-y-auto" aria-label="Ficha de la unidad" ref={setPanel}>
            {selected ? (
              <UnitPanel
                key={selected.id}
                unit={selected}
                canManage={canManage}
                canViewSales={canSales}
                canCreateSale={canCreateSale}
                onClose={() => setSelectedId(null)}
              />
            ) : (
              <p className="rounded border border-dashed border-forest-900/25 px-5 py-8 text-center text-[13px] text-sage-600">
                Toca una unidad del mapa o de la tabla para ver su ficha.
              </p>
            )}
          </aside>
        </div>
      )}
    </>
  );
}

function ProjectBody({ id, canManage, canSales, canCreateSale }: { id: string; canManage: boolean; canSales: boolean; canCreateSale: boolean }) {
  const { data, isLoading, error } = useProject(id);
  if (isLoading) return <p role="status" aria-busy="true">Cargando…</p>;
  if (error || !data) {
    return <Alert variant="destructive"><AlertDescription>{constructoraError(error, 'No se pudo cargar el proyecto.')}</AlertDescription></Alert>;
  }
  return (
    <>
      <ProjectGallery project={data} canManage={canManage} />
      <ProjectDetail project={data} canManage={canManage} canSales={canSales} canCreateSale={canCreateSale} />
    </>
  );
}

export default function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const can = useCan();
  const { modules, pending } = useModulesState();
  const canView = can('constructora.projects.view');
  const canManage = can('constructora.projects.manage');
  const canSales = can('constructora.sales.view');
  const canCreateSale = can('constructora.sales.create');
  const canSettings = can('constructora.settings');
  const [copying, setCopying] = useState(false);
  const router = useRouter();

  // El título es el nombre del proyecto; la consulta espera a que el marco deje pasar (módulo y permiso).
  const project = useProject(id, { enabled: !pending && modules.includes('constructora') && canView });
  const data = project.data;

  async function copyLink() {
    setCopying(true);
    try {
      const { public_key } = await constructoraAPI.getSettings();
      // Sin clave la API pública está apagada: un link con `key=` vacío abre «el enlace no es válido».
      if (!public_key) {
        toast.error('Todavía no hay clave pública, así que el link no funcionaría. Créala en Configuración › Página web y API pública.', {
          action: { label: 'Ir a crearla', onClick: () => router.push('/settings/constructora#cs-api') },
        });
        return;
      }
      await navigator.clipboard.writeText(`${window.location.origin}/disponibilidad?key=${public_key}${data?.code ? `&project=${encodeURIComponent(data.code)}` : ''}`);
      toast.success('Link de disponibilidad copiado');
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo copiar el link.'));
    } finally {
      setCopying(false);
    }
  }

  const actions = (
    <>
      {canManage && <Link href={`/constructora/projects/${id}/edit`} className="cf-btn cf-btn--secondary">Editar proyecto</Link>}
      {canSettings && (
        <button type="button" className="cf-btn cf-btn--secondary" onClick={copyLink} disabled={copying}>
          Copiar link de disponibilidad
        </button>
      )}
      {canCreateSale && <Link href={`/constructora/sales/new?project=${id}`} className="cf-btn cf-btn--primary">Nueva venta</Link>}
    </>
  );

  return (
    <ConstructoraPage
      permission="constructora.projects.view"
      eyebrow={data ? `Constructora · ${data.code}` : 'Constructora'}
      title={data?.name ?? 'Proyecto'}
      description={data ? [PROJECT_STATUS_LABELS[data.status], data.location].filter(Boolean).join(' · ') : undefined}
      actions={actions}
    >
      <ProjectBody id={id} canManage={canManage} canSales={canSales} canCreateSale={canCreateSale} />
    </ConstructoraPage>
  );
}
