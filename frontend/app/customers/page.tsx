import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronLeft, ChevronRight, Plus, Search, Users } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { PageHeader } from '@/components/cf/PageHeader';
import { KpiStrip } from '@/components/cf/KpiStrip';
import { StatusTabs } from '@/components/cf/StatusTabs';
import { DataTable, type DataTableSort } from '@/components/ui/data-table';
import { customersAPI, type CustomerListItem, type CustomerStats } from '@/lib/api/customers';
import { apiFieldErrors } from '@/lib/api/errors';
import { formatDisplayIDNumber } from '@/lib/utils/id-formatter';
import { useIsMobile } from '@/components/layout/useIsMobile';
import { MontosPorMoneda } from '@/components/cf/MontosPorMoneda';
import { CUSTOMER_STATUS, fecha, telRD } from './format';
import ClientesMovil from './ClientesMovil';

const PAGE_SIZE = 20;

type Tab = 'todos' | 'active' | 'inactive' | 'mora' | 'blacklisted';

function filtroDe(tab: Tab): { status?: string; in_arrears?: boolean } {
  if (tab === 'mora') return { in_arrears: true };
  if (tab === 'todos') return {};
  return { status: tab };
}

/** Columna de la tabla → campo de orden del API (todo el directorio, no la página). */
const ORDEN: Record<string, string> = {
  cliente: 'first_name,last_name',
  codigo: 'customer_id',
  telefono: 'phone',
  prestamos: '_active_loans',
  balance: '_total_balance',
  estado: 'status',
  ultimo_pago: '_last_payment_date',
};

function orderingDe(sort: DataTableSort | undefined): string | undefined {
  const campo = sort ? ORDEN[sort.id] : undefined;
  if (!campo || !sort) return undefined;
  return sort.desc ? campo.split(',').map((c) => `-${c}`).join(',') : campo;
}

const COLUMNAS: ColumnDef<CustomerListItem, any>[] = [
  {
    id: 'cliente',
    header: 'Cliente',
    accessorFn: (c) => c.full_name || `${c.first_name} ${c.last_name}`.trim(),
    cell: ({ row, getValue }) => (
      <>
        <Link href={`/customers/${row.original.id}`} className="font-medium hover:underline">
          {getValue() as string}
        </Link>
        <span className="cf-table__sub cf-mono">{formatDisplayIDNumber(row.original.id_number, row.original.id_type)}</span>
      </>
    ),
  },
  { id: 'codigo', header: 'Código', accessorKey: 'customer_id', cell: ({ getValue }) => <span className="cf-mono">{getValue()}</span> },
  {
    id: 'telefono',
    header: 'Teléfono',
    accessorFn: (c) => telRD(c.phone),
    cell: ({ getValue }) => <span className="cf-mono whitespace-nowrap">{(getValue() as string) || '—'}</span>,
  },
  {
    id: 'prestamos',
    header: 'Préstamos',
    accessorKey: 'active_loans',
    meta: { type: 'num' },
    cell: ({ row }) => (
      <span className="cf-mono" title={`${row.original.active_loans} activos de ${row.original.total_loans}`}>
        {row.original.active_loans}/{row.original.total_loans}
      </span>
    ),
  },
  {
    id: 'balance',
    header: 'Balance',
    accessorKey: 'total_balance',
    meta: { type: 'num' },
    cell: ({ row }) => (
      <span className="cf-amount whitespace-nowrap">
        <MontosPorMoneda montos={row.original.total_balance} decimales={2} />
      </span>
    ),
  },
  {
    id: 'estado',
    header: 'Estado',
    accessorFn: (c) => (c.in_arrears && c.status === 'active' ? 'En mora' : CUSTOMER_STATUS[c.status]?.label ?? c.status),
    cell: ({ row, getValue }) => {
      const mora = row.original.in_arrears && row.original.status === 'active';
      const badge = mora ? 'cf-badge--mora' : CUSTOMER_STATUS[row.original.status]?.badge ?? 'cf-badge--inactivo';
      return <span className={`cf-badge ${badge}`}>{getValue() as string}</span>;
    },
  },
  {
    id: 'ultimo_pago',
    header: 'Último pago',
    accessorKey: 'last_payment_date',
    meta: { type: 'date' },
    cell: ({ getValue }) => <span className="cf-mono whitespace-nowrap">{fecha(getValue() as string | null)}</span>,
  },
];

export default function CustomersListPage() {
  const movil = useIsMobile();
  const movilRef = useRef(movil);
  movilRef.current = movil;
  const [tab, setTab] = useState<Tab>('todos');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<DataTableSort | undefined>();
  const [rows, setRows] = useState<CustomerListItem[]>([]);
  const [count, setCount] = useState(0);
  const [stats, setStats] = useState<CustomerStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // La búsqueda viaja al servidor tras una pausa corta al escribir.
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  // Sólo la última petición escribe la tabla: una respuesta lenta de un filtro anterior se descarta.
  const ultima = useRef(0);
  const cargar = useCallback(async () => {
    const id = ++ultima.current;
    setLoading(true);
    setError(null);
    try {
      const res = await customersAPI.getCustomers({
        page,
        page_size: PAGE_SIZE,
        search: query || undefined,
        ordering: orderingDe(sort),
        ...filtroDe(tab),
      });
      if (id !== ultima.current) return;
      const nuevas = res.results ?? [];
      // En móvil «Ver más» acumula páginas; cualquier cambio de filtro/orden vuelve a la página 1 y reemplaza.
      setRows((prev) => (movilRef.current && page > 1 ? [...prev, ...nuevas.filter((n) => !prev.some((r) => r.id === n.id))] : nuevas));
      setCount(res.count ?? 0);
    } catch (err) {
      if (id !== ultima.current) return;
      setError(apiFieldErrors(err, {}).summary ?? 'No se pudieron cargar los clientes.');
    } finally {
      if (id === ultima.current) setLoading(false);
    }
  }, [page, query, tab, sort]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    let vivo = true;
    customersAPI
      .getStats({ search: query || undefined })
      .then((s) => vivo && setStats(s))
      .catch(() => vivo && setStats(null));
    return () => {
      vivo = false;
    };
  }, [query]);

  const tabs = useMemo(
    () => [
      { id: 'todos', label: 'Todos', count: stats?.total },
      { id: 'active', label: 'Activos', count: stats?.active },
      { id: 'inactive', label: 'Inactivos', count: stats?.inactive },
      { id: 'mora', label: 'En mora', count: stats?.in_arrears },
      { id: 'blacklisted', label: 'Lista negra', count: stats?.blacklisted },
    ],
    [stats],
  );

  const kpis = [
    { label: 'Total clientes', value: stats ? stats.total.toLocaleString('es-DO') : '—' },
    { label: 'Activos', value: stats ? stats.active.toLocaleString('es-DO') : '—' },
    {
      label: 'En mora',
      value: stats ? stats.in_arrears.toLocaleString('es-DO') : '—',
      tone: stats && stats.in_arrears > 0 ? ('overdue' as const) : undefined,
      hint: 'con una cuota vencida sin pagar',
    },
    { label: 'Nuevos este mes', value: stats ? `+${stats.new_this_month.toLocaleString('es-DO')}` : '—' },
  ];

  if (movil) {
    return (
      <ClientesMovil
        filas={rows}
        total={count}
        busqueda={search}
        setBusqueda={setSearch}
        filtro={tab}
        setFiltro={(f) => {
          setTab(f);
          setPage(1);
        }}
        conteos={{ todos: stats?.total, active: stats?.active, mora: stats?.in_arrears }}
        orden={sort}
        setOrden={(o) => {
          setSort(o);
          setPage(1);
        }}
        cargarMas={rows.length < count ? () => setPage((n) => n + 1) : undefined}
        cargando={loading}
        error={error}
        reintentar={() => void cargar()}
      />
    );
  }

  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const desde = count === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const hasta = Math.min(page * PAGE_SIZE, count);

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <PageHeader
          eyebrow="Operación · Directorio de clientes"
          title="Clientes"
          actions={
            <Link href="/customers/new" className="cf-btn cf-btn--primary">
              <Plus aria-hidden="true" />
              Nuevo cliente
            </Link>
          }
        />

        <div className="cf-customers-toolbar cf-rule-b">
          <label className="cf-customers-search">
            <Search aria-hidden="true" />
            <span className="sr-only">Buscar clientes</span>
            <input
              type="search"
              className="cf-input"
              placeholder="Buscar por nombre, cédula, código o teléfono…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="min-w-0 max-w-full overflow-x-auto">
            <StatusTabs
              label="Estado del cliente"
              tabs={tabs}
              value={tab}
              onChange={(id) => {
                setTab(id as Tab);
                setPage(1);
              }}
            />
          </div>
        </div>

        <div className="py-6 cf-rule-b">
          <KpiStrip items={kpis} />
        </div>

        {error ? (
          <div role="alert" className="cf-empty">
            <p className="cf-empty__title">No se pudieron cargar los clientes</p>
            <p className="cf-empty__text">{error}</p>
            <div className="cf-empty__actions">
              <button type="button" className="cf-btn cf-btn--secondary" onClick={() => void cargar()}>
                Reintentar
              </button>
            </div>
          </div>
        ) : (
          <div className="cf-table-scroll" aria-busy={loading}>
            <DataTable
              columns={COLUMNAS}
              data={rows}
              sort={sort}
              onSortChange={(next) => {
                setSort(next);
                setPage(1);
              }}
              empty={
                loading ? (
                  <p className="py-10 text-center text-[13px] text-sage-600">Cargando clientes…</p>
                ) : (
                  <div className="cf-empty">
                    <Users aria-hidden="true" />
                    <p className="cf-empty__title">{query || tab !== 'todos' ? 'Ningún cliente coincide' : 'Todavía no hay clientes'}</p>
                    <p className="cf-empty__text">
                      {query || tab !== 'todos'
                        ? 'Pruebe con otra búsqueda u otra pestaña.'
                        : 'Registre el primero con su cédula; los datos del padrón se completan solos.'}
                    </p>
                    {!query && tab === 'todos' ? (
                      <div className="cf-empty__actions">
                        <Link href="/customers/new" className="cf-btn cf-btn--primary">
                          <Plus aria-hidden="true" />
                          Nuevo cliente
                        </Link>
                      </div>
                    ) : null}
                  </div>
                )
              }
            />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 py-5 cf-rule-t">
          <span className="font-mono text-[11px] text-sage-600 tabular-nums">
            {count ? `Mostrando ${desde}–${hasta} de ${count.toLocaleString('es-DO')} clientes` : 'Sin resultados'}
          </span>
          {pages > 1 ? (
            <div className="flex items-center gap-2">
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>
                <ChevronLeft aria-hidden="true" />
                Anterior
              </button>
              <span className="font-mono text-[11px] text-sage-600 tabular-nums">
                {page} / {pages}
              </span>
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={page >= pages || loading} onClick={() => setPage(page + 1)}>
                Siguiente
                <ChevronRight aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
}
