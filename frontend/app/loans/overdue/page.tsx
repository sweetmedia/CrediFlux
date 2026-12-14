import { useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Banknote, ChevronLeft, ChevronRight, MessageCircle, Phone, Search } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { useSearchParams } from '@/lib/navigation';
import { PageHeader } from '@/components/cf/PageHeader';
import { KpiStrip, type KpiItem } from '@/components/cf/KpiStrip';
import { StatusTabs } from '@/components/cf/StatusTabs';
import { DataTable, type DataTableSort } from '@/components/ui/data-table';
import { ErrorState } from '@/components/ui/error-state';
import { PermissionGate } from '@/components/auth/PermissionGate';
import { useIsMobile } from '@/components/layout/useIsMobile';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';
import { apiFieldErrors } from '@/lib/api/errors';
import { loansAPI, type OverdueParams, type OverdueRow, type OverdueTramo } from '@/lib/api/loans';
import { elegirDashboard, puedeAlternar } from '@/app/dashboard/elegir';
import { diasHasta, fechaCelda, money, telRD, waNumber } from '@/app/customers/format';
import { MontosPorMoneda } from '@/components/cf/MontosPorMoneda';
import { useConfig } from '@/lib/contexts/ConfigContext';
import { formatMontos, sumarPorMoneda, type Montos } from '@/lib/utils/montos';
import { simboloMoneda } from '@/lib/utils/currency';
import AsignarCobrador from './AsignarCobrador';
import MoraMovil, { type TabMora } from './MoraMovil';

const PAGE_SIZE = 25;

type Tab = 'todos' | OverdueTramo | 'promesa';

/** Columna de la tabla → campo de orden del API (todo el tablero, no la página). */
const ORDEN: Record<string, string> = {
  prestamo: 'numero',
  cliente: 'cliente',
  vencido: 'vencido',
  mora: 'mora',
  dias: 'dias',
  ultima_gestion: 'ultima_gestion',
};
/** Columnas numéricas: la primera vez se ordenan de mayor a menor. */
const MAYOR_PRIMERO = new Set(['vencido', 'mora', 'dias']);

const ORDEN_INICIAL: DataTableSort = { id: 'dias', desc: true };

function orderingDe(sort: DataTableSort | undefined): string | undefined {
  const campo = sort ? ORDEN[sort.id] : undefined;
  return campo && sort ? (sort.desc ? `-${campo}` : campo) : undefined;
}

/** Vencido de las filas, por moneda y redondeado a centavos (no se suman monedas distintas). */
function sumaVencido(filas: OverdueRow[]): Montos {
  const total = sumarPorMoneda(filas, (f) => f.moneda, (f) => f.vencido);
  return Object.fromEntries(Object.entries(total).map(([m, v]) => [m, Math.round(Number(v) * 100) / 100]));
}

function Casilla({ marcada, onChange, label, indeterminada = false }: { marcada: boolean; onChange: () => void; label: string; indeterminada?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminada;
  }, [indeterminada]);
  return <input ref={ref} type="checkbox" className="cf-checkbox" aria-label={label} checked={marcada} onChange={onChange} />;
}

export default function OverdueLoansPage() {
  const movil = useIsMobile();
  const { config } = useConfig();
  const { user } = useAuth();
  const can = useCan();
  const puedeAsignar = can('collections.supervise');
  const veMesa = !!user && (elegirDashboard(user, can) === 'cobranza' || puedeAlternar(user, can));

  const [tab, setTab] = useState<Tab>('todos');
  const [sinGestion, setSinGestion] = useState(false);
  // `?collector=<id>` (p. ej. desde el detalle de un usuario) sólo da el filtro inicial.
  const collectorInicial = useSearchParams().get('collector') ?? '';
  const [collector, setCollector] = useState(collectorInicial);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<DataTableSort | undefined>(ORDEN_INICIAL);
  const [seleccion, setSeleccion] = useState<Set<string>>(new Set());
  const [asignando, setAsignando] = useState(false);
  const [acumuladas, setAcumuladas] = useState<OverdueRow[]>([]);

  // La búsqueda viaja al servidor tras una pausa corta al escribir.
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const params: OverdueParams = {
    tramo: tab !== 'todos' && tab !== 'promesa' ? tab : '',
    con_promesa: tab === 'promesa',
    sin_gestion: sinGestion,
    collector: collector || undefined,
    search: query || undefined,
    ordering: orderingDe(sort),
    page,
  };
  const board = useQuery({
    queryKey: ['overdue-board', params],
    queryFn: () => loansAPI.getOverdueBoard(params),
    placeholderData: keepPreviousData,
  });
  const cobradores = useQuery({ queryKey: ['collectors'], queryFn: () => loansAPI.getCollectors() });

  // Nombre del cobrador filtrado: de la lista de elegibles o, si ya no lo es, de sus filas.
  const nombreCobrador =
    (cobradores.data ?? []).find((c) => String(c.id) === collector)?.nombre ??
    board.data?.results.find((f) => String(f.collector) === collector)?.collector_name ??
    undefined;

  const data = board.data;
  const filas = useMemo(() => data?.results ?? [], [data]);
  const count = data?.count ?? 0;
  const cargando = board.isFetching;
  const error = board.isError ? apiFieldErrors(board.error, {}).summary ?? 'No se pudo cargar la mora.' : null;
  const filtrado = !!query || tab !== 'todos' || sinGestion || !!collector;

  // En móvil «Ver más» acumula páginas; cualquier cambio de filtro/orden vuelve a la página 1 y reemplaza.
  useEffect(() => {
    if (!data || board.isPlaceholderData) return;
    setAcumuladas((prev) => (page > 1 ? [...prev, ...data.results.filter((n) => !prev.some((r) => r.id === n.id))] : data.results));
  }, [data, board.isPlaceholderData, page]);

  /** Todo cambio de filtro, búsqueda u orden vuelve a la página 1 y suelta la selección. */
  const reiniciar = () => {
    setPage(1);
    setSeleccion(new Set());
  };
  const elegirTab = (id: string) => {
    setTab(id as Tab);
    reiniciar();
  };
  const ordenar = (next: DataTableSort) => {
    setSort(next.id !== sort?.id && MAYOR_PRIMERO.has(next.id) ? { id: next.id, desc: true } : next);
    reiniciar();
  };
  const irA = (n: number) => {
    setPage(n);
    setSeleccion(new Set());
  };

  const conteos = data?.conteos;
  const tabs: TabMora[] = [
    { id: 'todos', label: 'Todos', count: conteos?.todos },
    { id: '1-30', label: '1–30 días', count: conteos?.['1-30'] },
    { id: '31-60', label: '31–60 días', count: conteos?.['31-60'] },
    { id: '61-90', label: '61–90 días', count: conteos?.['61-90'] },
    { id: '90+', label: 'Más de 90 días', count: conteos?.['90+'] },
    { id: 'promesa', label: 'Con promesa', count: conteos?.con_promesa },
  ];

  const seleccionadas = filas.filter((f) => seleccion.has(f.id));
  const todasMarcadas = filas.length > 0 && seleccionadas.length === filas.length;
  const alternar = (id: string) =>
    setSeleccion((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const alternarTodas = () => setSeleccion(todasMarcadas ? new Set() : new Set(filas.map((f) => f.id)));

  const columnas = useMemo<ColumnDef<OverdueRow, any>[]>(() => {
    const cols: ColumnDef<OverdueRow, any>[] = [];
    if (puedeAsignar) {
      cols.push({
        id: 'sel',
        meta: { sortable: false },
        header: () => (
          <Casilla
            label="Seleccionar todo"
            marcada={todasMarcadas}
            indeterminada={!todasMarcadas && seleccionadas.length > 0}
            onChange={alternarTodas}
          />
        ),
        cell: ({ row }) => (
          <Casilla label={`Seleccionar ${row.original.cliente}`} marcada={seleccion.has(row.original.id)} onChange={() => alternar(row.original.id)} />
        ),
      });
    }
    cols.push(
      {
        id: 'prestamo',
        header: 'Préstamo',
        accessorKey: 'numero',
        cell: ({ row }) => (
          <Link href={`/loans/${row.original.id}`} className="cf-mono font-medium hover:underline">
            {row.original.numero}
          </Link>
        ),
      },
      {
        id: 'cliente',
        header: 'Cliente',
        accessorKey: 'cliente',
        cell: ({ row }) => (
          <>
            <span className="font-medium">{row.original.cliente}</span>
            {row.original.telefono ? <span className="cf-table__sub cf-mono">{telRD(row.original.telefono)}</span> : null}
          </>
        ),
      },
      {
        id: 'cobrador',
        header: 'Cobrador',
        accessorKey: 'collector_name',
        meta: { sortable: false },
        cell: ({ row }) =>
          row.original.collector_name ? (
            <span>
              {row.original.collector_name}
              {row.original.collector_elegible === false ? <span className="text-flame-700"> (inactivo)</span> : null}
            </span>
          ) : (
            <span className="cf-pill cf-pill--mora">Sin asignar</span>
          ),
      },
      {
        id: 'vencido',
        header: 'Vencido',
        accessorKey: 'vencido',
        meta: { type: 'num' },
        cell: ({ row }) => (
          <>
            <span className="cf-amount">{money(row.original.vencido, row.original.moneda)}</span>
            <span className="cf-table__sub">{row.original.cuotas_vencidas === 1 ? '1 cuota' : `${row.original.cuotas_vencidas} cuotas`}</span>
          </>
        ),
      },
      {
        id: 'mora',
        header: 'Mora',
        accessorKey: 'mora',
        meta: { type: 'num' },
        cell: ({ row, getValue }) => <span className="cf-amount">{money(getValue() as string, row.original.moneda)}</span>,
      },
      {
        id: 'dias',
        header: 'Días',
        accessorKey: 'dias',
        meta: { type: 'num' },
        cell: ({ row }) => (
          <span className={`cf-pill ${row.original.dias > 90 ? 'cf-pill--heavy-mora' : 'cf-pill--mora'}`}>{row.original.dias}</span>
        ),
      },
      {
        id: 'ultima_gestion',
        header: 'Última gestión',
        accessorFn: (r) => r.ultima_gestion?.fecha ?? '',
        meta: { type: 'date' },
        cell: ({ row }) => {
          const g = row.original.ultima_gestion;
          if (!g) return <span className="cf-table__sub">—</span>;
          return (
            <>
              <span>{g.tipo_label}</span>
              <span className="cf-table__sub cf-mono">{fechaCelda(g.fecha)}</span>
            </>
          );
        },
      },
      {
        id: 'promesa',
        header: 'Promesa',
        accessorFn: (r) => r.promesa?.fecha ?? '',
        meta: { sortable: false, type: 'date' },
        cell: ({ row }) => {
          const p = row.original.promesa;
          if (!p) return <span className="cf-table__sub">—</span>;
          const monto = parseFloat(p.monto) > 0 ? <span className="cf-table__sub cf-mono">{money(p.monto, row.original.moneda)}</span> : null;
          return diasHasta(p.fecha) === 0 ? (
            <>
              <span className="cf-pill cf-pill--today">Hoy</span>
              {monto}
            </>
          ) : (
            <>
              <span className="cf-mono whitespace-nowrap">{fechaCelda(p.fecha)}</span>
              {monto}
            </>
          );
        },
      },
      {
        id: 'acciones',
        header: 'Acciones',
        meta: { sortable: false, type: 'num' },
        cell: ({ row }) => {
          const f = row.original;
          return (
            <span className="cf-overdue-actions">
              {f.telefono ? (
                <>
                  <a
                    href={`https://wa.me/${waNumber(f.telefono)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cf-btn cf-btn--ghost cf-btn--icon"
                    aria-label={`WhatsApp a ${f.cliente}`}
                    title="WhatsApp"
                  >
                    <MessageCircle aria-hidden="true" />
                  </a>
                  <a href={`tel:${f.telefono.replace(/[^\d+]/g, '')}`} className="cf-btn cf-btn--ghost cf-btn--icon" aria-label={`Llamar a ${f.cliente}`} title="Llamar">
                    <Phone aria-hidden="true" />
                  </a>
                </>
              ) : null}
              <Link href={`/payments/new?loan=${f.id}`} className="cf-btn cf-btn--ghost cf-btn--icon" aria-label={`Registrar pago de ${f.cliente}`} title="Registrar pago">
                <Banknote aria-hidden="true" />
              </Link>
            </span>
          );
        },
      },
    );
    return cols;
    // alternar/alternarTodas sólo tocan `seleccion` por su setter; las dependencias reales son estas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [puedeAsignar, seleccion, todasMarcadas, seleccionadas.length, filas]);

  if (movil) {
    return (
      <MoraMovil
        filas={acumuladas}
        total={count}
        resumen={data?.resumen}
        tabs={tabs}
        tab={tab}
        setTab={elegirTab}
        busqueda={search}
        setBusqueda={setSearch}
        orden={sort}
        setOrden={ordenar}
        cargarMas={acumuladas.length < count ? () => irA(page + 1) : undefined}
        cargando={cargando}
        error={error}
        reintentar={() => void board.refetch()}
        cobrador={collector ? (collector === 'none' ? 'Sin cobrador' : nombreCobrador ?? `#${collector}`) : null}
        quitarCobrador={() => {
          setCollector('');
          reiniciar();
        }}
      />
    );
  }

  const r = data?.resumen;
  const pcts = r ? Object.entries(r.pct_cartera) : [];
  const hintPct =
    pcts.length === 0
      ? undefined
      : pcts.length === 1
        ? `${pcts[0][1].toFixed(1)} % de la cartera`
        : `${pcts.map(([m, p]) => `${simboloMoneda(m)} ${p.toFixed(1)} %`).join(' · ')} de la cartera`;
  const kpis: KpiItem[] = [
    {
      label: 'Saldo en riesgo',
      value: r ? <MontosPorMoneda montos={r.saldo_en_riesgo} decimales={2} /> : '—',
      tone: 'overdue',
      hint: hintPct,
    },
    {
      label: 'Cuotas vencidas',
      value: r ? <MontosPorMoneda montos={r.vencido} decimales={2} /> : '—',
      hint: r ? `${r.cuotas_vencidas} cuotas` : undefined,
    },
    { label: 'Mora acumulada', value: r ? <MontosPorMoneda montos={r.mora} decimales={2} /> : '—', hint: 'recargos por atraso' },
    { label: 'Días promedio', value: r ? r.dias_promedio.toLocaleString('es-DO') : '—', hint: 'de atraso por préstamo' },
    {
      label: 'Promesas activas',
      value: r ? <MontosPorMoneda montos={r.promesas.monto} decimales={2} /> : '—',
      hint: r ? `${r.promesas.prestamos} préstamos · ${r.promesas.hoy} vence hoy` : undefined,
    },
  ];

  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const desde = count === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const hasta = count === 0 ? 0 : desde + filas.length - 1;

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <PageHeader
          eyebrow="Cartera"
          title="Préstamos en mora"
          subtitle={conteos ? `${conteos.todos} préstamos, ${conteos.con_promesa} con promesa de pago activa.` : undefined}
          actions={
            veMesa ? (
              <Link href={user && elegirDashboard(user, can) === 'cobranza' ? '/dashboard' : '/dashboard?vista=cobranza'} className="cf-btn cf-btn--secondary">
                Mesa de cobranza
              </Link>
            ) : undefined
          }
        />

        <div className="py-6 cf-rule-b">
          <KpiStrip items={kpis} />
        </div>

        <div className="mt-6 min-w-0 max-w-full overflow-x-auto">
          <StatusTabs label="Antigüedad de la mora" tabs={tabs} value={tab} onChange={elegirTab} />
        </div>

        <div className="cf-overdue-bar">
          <label className="cf-customers-search">
            <Search aria-hidden="true" />
            <span className="sr-only">Buscar préstamos en mora</span>
            <input
              type="search"
              className="cf-input"
              placeholder="Cliente, préstamo o teléfono"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="cf-filter"
            aria-pressed={sinGestion}
            onClick={() => {
              setSinGestion(!sinGestion);
              reiniciar();
            }}
          >
            Sin gestión 7 días
            {conteos ? <span className="cf-filter__count">{conteos.sin_gestion}</span> : null}
          </button>
          <button
            type="button"
            className="cf-filter"
            aria-pressed={collector === 'none'}
            onClick={() => {
              setCollector(collector === 'none' ? '' : 'none');
              reiniciar();
            }}
          >
            Sin cobrador
            {conteos ? <span className="cf-filter__count">{conteos.sin_cobrador}</span> : null}
          </button>
          <select
            className="cf-select cf-overdue-bar__select"
            aria-label="Cobrador"
            value={collector}
            onChange={(e) => {
              setCollector(e.target.value);
              reiniciar();
            }}
          >
            <option value="">Cobrador: todos</option>
            <option value="none">Sin asignar</option>
            {(cobradores.data ?? []).map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.nombre}
              </option>
            ))}
          </select>
        </div>

        <PermissionGate code="collections.supervise">
          {seleccionadas.length > 0 ? (
            <div className="cf-overdue-bulk">
              <span className="cf-overdue-bulk__n">{`${seleccionadas.length} seleccionados · ${formatMontos(sumaVencido(seleccionadas), config.currency, { decimales: 2 })}`}</span>
              <button type="button" className="cf-btn cf-btn--sm" onClick={() => setAsignando(true)}>
                Asignar cobrador
              </button>
            </div>
          ) : null}
        </PermissionGate>

        {error ? (
          <ErrorState variant="page" title="No se pudo cargar la mora" message={error} onRetry={async () => {
              await board.refetch();
            }} />
        ) : (
          <div className="cf-table-scroll" aria-busy={cargando}>
            <DataTable
              columns={columnas}
              data={filas}
              sort={sort}
              onSortChange={ordenar}
              empty={
                board.isLoading ? (
                  <p className="py-10 text-center text-[13px] text-sage-600">Cargando préstamos…</p>
                ) : (
                  <div className="cf-empty">
                    <p className="cf-empty__title">{filtrado ? 'Ningún préstamo coincide con el filtro.' : 'No hay préstamos en mora.'}</p>
                  </div>
                )
              }
            />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 py-5 cf-rule-t">
          <span className="font-mono text-[11px] text-sage-600 tabular-nums">
            {count ? `Mostrando ${desde}–${hasta} de ${count.toLocaleString('es-DO')} préstamos` : 'Sin resultados'}
          </span>
          {pages > 1 ? (
            <div className="flex items-center gap-2">
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={page <= 1 || cargando} onClick={() => irA(page - 1)}>
                <ChevronLeft aria-hidden="true" />
                Anterior
              </button>
              <span className="font-mono text-[11px] text-sage-600 tabular-nums">
                {page} / {pages}
              </span>
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={page >= pages || cargando} onClick={() => irA(page + 1)}>
                Siguiente
                <ChevronRight aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {puedeAsignar ? (
        <AsignarCobrador
          open={asignando}
          onOpenChange={setAsignando}
          loanIds={seleccionadas.map((f) => f.id)}
          onDone={() => setSeleccion(new Set())}
        />
      ) : null}
    </main>
  );
}
