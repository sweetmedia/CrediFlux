import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronLeft, ChevronRight, FileText, Plus, Search } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { useSearchParams } from '@/lib/navigation';
import { PageHeader } from '@/components/cf/PageHeader';
import { KpiStrip, type KpiItem } from '@/components/cf/KpiStrip';
import { StatusTabs } from '@/components/cf/StatusTabs';
import { DataTable, type DataTableSort } from '@/components/ui/data-table';
import { loansAPI, type LoanListItem, type LoanStats } from '@/lib/api/loans';
import { apiFieldErrors } from '@/lib/api/errors';
import { useCan } from '@/lib/permissions';
import { formatDisplayIDNumber } from '@/lib/utils/id-formatter';
import { useIsMobile } from '@/components/layout/useIsMobile';
import PrestamosMovil from './PrestamosMovil';
import { LOAN_TYPES } from './new/schema';
import { MontosPorMoneda } from '@/components/cf/MontosPorMoneda';
import { LOAN_TYPE_LABEL, METHOD_LABEL, diasHasta, fecha, loanBadge, money, tasa } from './format';

const PAGE_SIZE = 20;

type Tab = 'todos' | 'pending' | 'approved' | 'active' | 'mora' | 'paid' | 'rejected';

function filtroDe(tab: Tab): { status?: string; in_arrears?: boolean } {
  if (tab === 'mora') return { in_arrears: true };
  if (tab === 'todos') return {};
  return { status: tab };
}

/** Columna de la tabla → campo de orden del API (toda la cartera, no la página). */
const ORDEN: Record<string, string> = {
  prestamo: 'loan_number',
  cliente: 'customer__first_name,customer__last_name',
  tipo: 'loan_type',
  monto: 'principal_amount',
  cuotas: '_paid_installments',
  tasa: 'interest_rate',
  balance: 'outstanding_balance',
  proxima: '_next_payment_date',
  // La mora se agrupa dentro de cada estado (activos al día y en mora no se mezclan).
  estado: 'status,_in_arrears',
};

function orderingDe(sort: DataTableSort | undefined): string | undefined {
  const campo = sort ? ORDEN[sort.id] : undefined;
  if (!campo || !sort) return undefined;
  return sort.desc ? campo.split(',').map((c) => `-${c}`).join(',') : campo;
}

/** Sin desembolso todavía no hay saldo ni cuotas que cobrar. */
const SIN_DESEMBOLSO = ['pending', 'approved', 'rejected'];

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

function hoyISO(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const COLUMNAS: ColumnDef<LoanListItem, any>[] = [
  {
    id: 'prestamo',
    header: 'Préstamo',
    accessorKey: 'loan_number',
    cell: ({ row, getValue }) => (
      <Link href={`/loans/${row.original.id}`} className="cf-mono font-medium hover:underline">
        {getValue() as string}
      </Link>
    ),
  },
  {
    id: 'cliente',
    header: 'Cliente',
    accessorKey: 'customer_name',
    cell: ({ row, getValue }) => (
      <>
        <Link href={`/customers/${row.original.customer}`} className="hover:underline">
          {getValue() as string}
        </Link>
        {row.original.customer_id_number ? (
          <span className="cf-table__sub cf-mono">
            {formatDisplayIDNumber(row.original.customer_id_number, row.original.customer_id_type ?? 'cedula')}
          </span>
        ) : null}
      </>
    ),
  },
  {
    id: 'tipo',
    header: 'Tipo · método',
    accessorFn: (l) => LOAN_TYPE_LABEL[l.loan_type] ?? l.loan_type,
    cell: ({ row, getValue }) => (
      <>
        {getValue() as string}
        <span className="cf-table__sub">{METHOD_LABEL[row.original.interest_type] ?? row.original.interest_type}</span>
      </>
    ),
  },
  {
    id: 'monto',
    header: 'Monto',
    accessorKey: 'principal_amount',
    meta: { type: 'num' },
    cell: ({ row, getValue }) => <span className="cf-amount">{money(getValue() as number, row.original.currency, 2)}</span>,
  },
  {
    id: 'cuotas',
    header: 'Cuotas',
    accessorKey: 'paid_installments',
    meta: { type: 'num' },
    cell: ({ row }) => {
      const { paid_installments: pagadas, total_installments: total } = row.original;
      if (!total) return <span className="cf-mono text-sage-600">—</span>;
      return (
        <span className="mini" title={`${pagadas} de ${total} cuotas pagadas`}>
          <span className="mini__bar">
            <span style={{ width: `${Math.min(100, Math.round((pagadas / total) * 100))}%` }} />
          </span>
          <span className="cf-mono">
            {pagadas}/{total}
          </span>
        </span>
      );
    },
  },
  {
    id: 'tasa',
    header: 'Tasa mensual',
    accessorKey: 'interest_rate',
    meta: { type: 'num' },
    cell: ({ getValue }) => <span className="cf-mono" title="mensual">{tasa(getValue() as string)}</span>,
  },
  {
    id: 'balance',
    header: 'Balance',
    accessorKey: 'outstanding_balance',
    meta: { type: 'num' },
    cell: ({ row, getValue }) => (
      <span className="cf-amount">{SIN_DESEMBOLSO.includes(row.original.status) ? '—' : money(getValue() as number, row.original.currency, 2)}</span>
    ),
  },
  {
    id: 'proxima',
    header: 'Próxima cuota',
    accessorKey: 'next_payment_date',
    meta: { type: 'date' },
    cell: ({ row, getValue }) => {
      const iso = getValue() as string | null;
      if (!iso) return <span className="cf-mono">—</span>;
      const dias = diasHasta(iso);
      return (
        <span className="cf-mono whitespace-nowrap">
          {fecha(iso)}
          {dias === 0 ? (
            <>
              {' '}
              <span className="cf-pill cf-pill--today">Hoy</span>
            </>
          ) : null}
          {dias < 0 && row.original.in_arrears ? <span className="cf-table__sub">vencida</span> : null}
        </span>
      );
    },
  },
  {
    id: 'estado',
    header: 'Estado',
    accessorFn: (l) => loanBadge(l).label,
    cell: ({ row }) => {
      const b = loanBadge(row.original);
      return <span className={`cf-badge ${b.cls}`}>{b.label}</span>;
    },
  },
];

export default function LoansListPage() {
  const movil = useIsMobile();
  const movilRef = useRef(movil);
  movilRef.current = movil;
  const can = useCan();
  // `?status=pending` elige la pestaña inicial (enlace del inicio móvil); no se sincroniza después.
  const statusInicial = useSearchParams().get('status');
  const [tab, setTab] = useState<Tab>(() => (statusInicial === 'pending' ? 'pending' : 'todos'));
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [tipo, setTipo] = useState('');
  const [oficial, setOficial] = useState('');
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<DataTableSort | undefined>();
  const [rows, setRows] = useState<LoanListItem[]>([]);
  const [count, setCount] = useState(0);
  const [stats, setStats] = useState<LoanStats | null>(null);
  const [statsError, setStatsError] = useState(false);
  const [oficiales, setOficiales] = useState<Record<string, string>>({});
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
      const res = await loansAPI.getLoans<LoanListItem>({
        page,
        page_size: PAGE_SIZE,
        search: query || undefined,
        loan_type: tipo || undefined,
        loan_officer: oficial || undefined,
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
      setError(apiFieldErrors(err, {}).summary ?? 'No se pudieron cargar los préstamos.');
    } finally {
      if (id === ultima.current) setLoading(false);
    }
  }, [page, query, tab, tipo, oficial, sort]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    let vivo = true;
    loansAPI
      .getStats({ search: query || undefined, loan_type: tipo || undefined, loan_officer: oficial || undefined })
      .then((s) => {
        if (!vivo) return;
        setStats(s);
        setStatsError(false);
        // Los oficiales se acumulan: filtrar por uno no hace desaparecer a los demás del selector.
        setOficiales((prev) => ({ ...prev, ...Object.fromEntries(s.officers.map((o) => [String(o.id), o.name])) }));
      })
      .catch(() => {
        if (!vivo) return;
        setStats(null);
        setStatsError(true);
      });
    return () => {
      vivo = false;
    };
  }, [query, tipo, oficial]);

  const cambiar = (fn: () => void) => {
    fn();
    setPage(1);
  };

  const tabs = useMemo(
    () => [
      { id: 'todos', label: 'Todos', count: stats?.total_count },
      { id: 'pending', label: 'Por aprobar', count: stats?.pending_count },
      { id: 'approved', label: 'Por desembolsar', count: stats?.approved_count },
      { id: 'active', label: 'Activos', count: stats?.active_count },
      { id: 'mora', label: 'En mora', count: stats?.overdue_count },
      { id: 'paid', label: 'Liquidados', count: stats?.paid_count },
      { id: 'rejected', label: 'Rechazados', count: stats?.rejected_count },
    ],
    [stats],
  );

  const hoy = new Date();
  const kpis: KpiItem[] = useMemo(() => {
    const sinDatos = statsError ? 'No se pudieron cargar las cifras' : 'Cargando…';
    if (!stats) {
      return ['Cartera activa', `Desembolsado · ${MESES[hoy.getMonth()]}`, 'Vencido +30 días', 'Por aprobar'].map((label) => ({
        label,
        value: '—',
        hint: sinDatos,
      }));
    }
    const vieja = stats.pending_oldest_date ? -diasHasta(stats.pending_oldest_date) : null;
    return [
      {
        label: 'Cartera activa',
        value: <MontosPorMoneda montos={stats.active_balance} corto />,
        hint: `${stats.active_count.toLocaleString('es-DO')} ${stats.active_count === 1 ? 'préstamo' : 'préstamos'}`,
      },
      {
        label: `Desembolsado · ${MESES[hoy.getMonth()]}`,
        value: <MontosPorMoneda montos={stats.disbursed_month_amount} corto />,
        hint: `${stats.disbursed_month_count} ${stats.disbursed_month_count === 1 ? 'préstamo nuevo' : 'préstamos nuevos'}`,
      },
      {
        label: 'Vencido +30 días',
        value: <MontosPorMoneda montos={stats.overdue_30_amount} corto />,
        tone: stats.overdue_30_count > 0 ? 'overdue' : undefined,
        hint: `${stats.overdue_30_count} ${stats.overdue_30_count === 1 ? 'préstamo' : 'préstamos'} · ${stats.overdue_count} en mora en total`,
      },
      {
        label: 'Por aprobar',
        value: <MontosPorMoneda montos={stats.pending_amount} corto />,
        hint:
          stats.pending_count === 0
            ? 'sin solicitudes'
            : `${stats.pending_count} ${stats.pending_count === 1 ? 'solicitud' : 'solicitudes'}${
                vieja !== null ? ` · la más vieja ${vieja <= 0 ? 'de hoy' : `${vieja} ${vieja === 1 ? 'día' : 'días'}`}` : ''
              }`,
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stats, statsError]);

  if (movil) {
    return (
      <PrestamosMovil
        filas={rows}
        total={count}
        busqueda={search}
        setBusqueda={setSearch}
        filtro={tab}
        setFiltro={(f) => cambiar(() => setTab(f))}
        conteos={{
          todos: stats?.total_count,
          pending: stats?.pending_count,
          approved: stats?.approved_count,
          active: stats?.active_count,
          mora: stats?.overdue_count,
          paid: stats?.paid_count,
          rejected: stats?.rejected_count,
        }}
        orden={sort}
        setOrden={(o) => cambiar(() => setSort(o))}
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
  const filtrado = Boolean(query || tipo || oficial || tab !== 'todos');

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <PageHeader
          eyebrow={
            <>
              {DIAS[hoy.getDay()]} {fecha(hoyISO(hoy))} &nbsp;—&nbsp; Cartera de préstamos
            </>
          }
          title="Préstamos"
          subtitle={
            stats ? (
              <>
                <span className="cf-mono">{stats.active_count.toLocaleString('es-DO')}</span> activos,{' '}
                <span className="cf-mono">{stats.pending_count.toLocaleString('es-DO')}</span> esperando aprobación y{' '}
                <span className="cf-mono">{stats.overdue_count.toLocaleString('es-DO')}</span> en mora.
              </>
            ) : undefined
          }
          actions={
            <>
              {can('collections.view') ? (
                <Link href="/loans/overdue" className="cf-btn cf-btn--secondary">
                  Ver mora
                </Link>
              ) : null}
              {can('loans.create') ? (
                <Link href="/loans/new" className="cf-btn cf-btn--primary">
                  <Plus aria-hidden="true" />
                  Nuevo préstamo
                </Link>
              ) : null}
            </>
          }
        />

        <div className="py-6 cf-rule-b">
          <KpiStrip items={kpis} />
        </div>

        <div className="mt-6 min-w-0 max-w-full overflow-x-auto">
          <StatusTabs
            label="Estado del préstamo"
            tabs={tabs}
            value={tab}
            onChange={(id) => cambiar(() => setTab(id as Tab))}
          />
        </div>

        <div className="cf-loans-toolbar">
          <label className="cf-customers-search">
            <Search aria-hidden="true" />
            <span className="sr-only">Buscar préstamo</span>
            <input
              type="search"
              className="cf-input"
              placeholder="Número, cliente o cédula"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Tipo de préstamo">
            {LOAN_TYPES.map((t) => (
              <button
                key={t.value}
                type="button"
                className="cf-filter"
                aria-pressed={tipo === t.value}
                onClick={() => cambiar(() => setTipo(tipo === t.value ? '' : t.value))}
              >
                {t.label}
              </button>
            ))}
          </div>
          <select
            className="cf-select cf-loans-toolbar__officer"
            aria-label="Oficial"
            value={oficial}
            onChange={(e) => cambiar(() => setOficial(e.target.value))}
          >
            <option value="">Oficial: todos</option>
            {Object.entries(oficiales)
              .sort((a, b) => a[1].localeCompare(b[1], 'es'))
              .map(([id, nombre]) => (
                <option key={id} value={id}>
                  {nombre}
                </option>
              ))}
          </select>
        </div>

        {error ? (
          <div role="alert" className="cf-empty">
            <p className="cf-empty__title">No se pudieron cargar los préstamos</p>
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
              className="cf-loans-table"
              sort={sort}
              onSortChange={(next) => cambiar(() => setSort(next))}
              empty={
                loading ? (
                  <p className="py-10 text-center text-[13px] text-sage-600">Cargando préstamos…</p>
                ) : (
                  <div className="cf-empty">
                    <FileText aria-hidden="true" />
                    <p className="cf-empty__title">{filtrado ? 'Ningún préstamo coincide' : 'Todavía no hay préstamos'}</p>
                    <p className="cf-empty__text">
                      {filtrado
                        ? 'Pruebe con otra búsqueda, otro filtro u otra pestaña.'
                        : 'La solicitud se crea con su contrato; luego se aprueba y se desembolsa.'}
                    </p>
                    {!filtrado && can('loans.create') ? (
                      <div className="cf-empty__actions">
                        <Link href="/loans/new" className="cf-btn cf-btn--primary">
                          <Plus aria-hidden="true" />
                          Nuevo préstamo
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
            {count ? `Mostrando ${desde}–${hasta} de ${count.toLocaleString('es-DO')}` : 'Sin resultados'}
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
