import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronLeft, ChevronRight, Download, Plus, Receipt, Search } from 'lucide-react';
import { toast } from 'sonner';
import Link from '@/lib/navigation/link';
import { useSearchParams } from '@/lib/navigation';
import { PageHeader } from '@/components/cf/PageHeader';
import { KpiStrip, type KpiItem } from '@/components/cf/KpiStrip';
import { StatusTabs } from '@/components/cf/StatusTabs';
import { DataTable, type DataTableSort } from '@/components/ui/data-table';
import { paymentsAPI, type PaymentFilters, type PaymentStats } from '@/lib/api/loans';
import { usersAPI } from '@/lib/api/users';
import { apiFieldErrors } from '@/lib/api/errors';
import { useCan } from '@/lib/permissions';
import type { LoanPayment } from '@/types';
import { MontosPorMoneda } from '@/components/cf/MontosPorMoneda';
import { sumarPorMoneda } from '@/lib/utils/montos';
import { PAYMENT_METHOD_LABEL, PAYMENT_STATUS, PayBar, SIN_EFECTO, fechaHora, money } from './format';

const PAGE_SIZE = 20;

type Tab = 'todos' | 'completed' | 'pending' | 'failed' | 'reversed';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function mesActual(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function nombreMes(mes: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(mes);
  return m ? MESES[Number(m[2]) - 1] ?? mes : mes;
}

/** Columna de la tabla → campo de orden del API (todos los pagos, no la página). */
const ORDEN: Record<string, string> = {
  recibo: 'payment_number',
  fecha: 'payment_date,created_at',
  cliente: 'loan__customer__first_name',
  metodo: 'payment_method',
  // «Aplicación» ordena por lo que fue a capital; «Cobró», por el nombre de quien cobró.
  aplicacion: 'principal_paid',
  cobro: 'created_by__first_name,created_by__last_name',
  monto: 'amount',
  estado: 'status',
};

function orderingDe(sort: DataTableSort | undefined): string | undefined {
  const campo = sort ? ORDEN[sort.id] : undefined;
  if (!campo || !sort) return undefined;
  return sort.desc ? campo.split(',').map((c) => `-${c}`).join(',') : campo;
}

function plural(n: number, uno: string, varios: string): string {
  return `${n.toLocaleString('es-DO')} ${n === 1 ? uno : varios}`;
}

const COLUMNAS: ColumnDef<LoanPayment, any>[] = [
  {
    id: 'recibo',
    header: 'Recibo',
    accessorKey: 'payment_number',
    cell: ({ row, getValue }) => (
      <Link href={`/payments/${row.original.id}`} className="cf-mono font-medium hover:underline">
        {getValue() as string}
      </Link>
    ),
  },
  {
    id: 'fecha',
    header: 'Fecha',
    accessorKey: 'payment_date',
    meta: { type: 'date' },
    cell: ({ row }) => <span className="cf-mono">{fechaHora(row.original.payment_date, row.original.created_at)}</span>,
  },
  {
    id: 'cliente',
    header: 'Cliente · préstamo',
    accessorKey: 'customer_name',
    cell: ({ row }) => {
      const p = row.original;
      return (
        <>
          {p.customer_id ? (
            <Link href={`/customers/${p.customer_id}`} className="block hover:underline">
              {p.customer_name}
            </Link>
          ) : (
            <span className="block">{p.customer_name}</span>
          )}
          <span className="cf-table__sub cf-mono">
            {p.loan_number}
            {p.cuotas_label ? ` · ${p.cuotas_label}` : ''}
          </span>
        </>
      );
    },
  },
  {
    id: 'metodo',
    header: 'Método',
    accessorFn: (p) => PAYMENT_METHOD_LABEL[p.payment_method] ?? p.payment_method,
  },
  {
    id: 'aplicacion',
    header: 'Aplicación',
    accessorKey: 'principal_paid',
    cell: ({ row }) => (
      <PayBar
        mora={row.original.late_fee_paid}
        interes={row.original.interest_paid}
        capital={row.original.principal_paid}
        moneda={row.original.currency}
      />
    ),
  },
  {
    id: 'cobro',
    header: 'Cobró',
    accessorFn: (p) => p.created_by_name ?? '—',
  },
  {
    id: 'monto',
    header: 'Monto',
    accessorKey: 'amount',
    meta: { type: 'num' },
    cell: ({ row }) => {
      const texto = money(row.original.amount, row.original.currency, 2);
      // Revertido o anulado: el dinero salió del préstamo, el monto queda tachado.
      return row.original.status === 'reversed' || row.original.status === 'cancelled' ? (
        <s className="cf-amount pay-struck">{texto}</s>
      ) : (
        <span className="cf-amount">{texto}</span>
      );
    },
  },
  {
    id: 'estado',
    header: 'Estado',
    accessorFn: (p) => PAYMENT_STATUS[p.status]?.label ?? p.status,
    cell: ({ row }) => {
      const e = PAYMENT_STATUS[row.original.status] ?? { label: row.original.status, cls: 'cf-badge--inactivo' };
      return <span className={`cf-badge ${e.cls}`}>{e.label}</span>;
    },
  },
];

interface Cobrador {
  id: number;
  nombre: string;
}

export default function PaymentsListPage() {
  const can = useCan();
  const searchParams = useSearchParams();
  const prestamo = searchParams.get('loan') ?? '';
  const [tab, setTab] = useState<Tab>('todos');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [metodo, setMetodo] = useState('');
  const [mes, setMes] = useState(mesActual());
  const [cobrador, setCobrador] = useState('');
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<DataTableSort | undefined>();
  const [rows, setRows] = useState<LoanPayment[]>([]);
  const [count, setCount] = useState(0);
  const [stats, setStats] = useState<PaymentStats | null>(null);
  const [statsError, setStatsError] = useState(false);
  const [cobradores, setCobradores] = useState<Cobrador[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportando, setExportando] = useState(false);
  const verEquipo = can('team.view');

  // La búsqueda viaja al servidor tras una pausa corta al escribir.
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const filtros = useMemo<PaymentFilters>(
    () => ({
      search: query || undefined,
      status: tab === 'todos' ? undefined : tab,
      payment_method: metodo || undefined,
      month: mes || undefined,
      created_by: cobrador || undefined,
      loan: prestamo || undefined,
      ordering: orderingDe(sort),
    }),
    [query, tab, metodo, mes, cobrador, prestamo, sort],
  );

  // Sólo la última petición escribe la tabla: una respuesta lenta de un filtro anterior se descarta.
  const ultima = useRef(0);
  const cargar = useCallback(async () => {
    const id = ++ultima.current;
    setLoading(true);
    setError(null);
    try {
      const res = await paymentsAPI.getPayments({ ...filtros, page, page_size: PAGE_SIZE });
      if (id !== ultima.current) return;
      setRows(res.results ?? []);
      setCount(res.count ?? 0);
    } catch (err) {
      if (id !== ultima.current) return;
      setError(apiFieldErrors(err, {}).summary ?? 'Revise la conexión e intente de nuevo.');
    } finally {
      if (id === ultima.current) setLoading(false);
    }
  }, [filtros, page]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  // Los KPI y los conteos de las pestañas son del mes elegido (o del actual si se ve todo el historial).
  const mesStats = mes || mesActual();
  useEffect(() => {
    let vivo = true;
    paymentsAPI
      .getStats(mesStats)
      .then((s) => {
        if (!vivo) return;
        setStats(s);
        setStatsError(false);
      })
      .catch(() => {
        if (!vivo) return;
        setStats(null);
        setStatsError(true);
      });
    return () => {
      vivo = false;
    };
  }, [mesStats]);

  // Quienes pueden haber cobrado: el equipo activo (sólo si el usuario puede ver el equipo).
  useEffect(() => {
    if (!verEquipo) return;
    let vivo = true;
    (async () => {
      const lista: Cobrador[] = [];
      for (let p = 1; p <= 5; p++) {
        const res = await usersAPI.getTeamMembers({ page: p, is_active: true });
        for (const u of res.results ?? []) {
          if (u.is_active) lista.push({ id: u.id, nombre: u.full_name || u.email });
        }
        if (!res.next) break;
      }
      if (vivo) setCobradores(lista.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')));
    })().catch(() => {
      if (vivo) setCobradores([]);
    });
    return () => {
      vivo = false;
    };
  }, [verEquipo]);

  const cambiar = (fn: () => void) => {
    fn();
    setPage(1);
  };

  const exportar = async () => {
    setExportando(true);
    try {
      await paymentsAPI.exportCsv(filtros);
    } catch {
      toast.error('No se pudo descargar el archivo. Intente de nuevo.');
    } finally {
      setExportando(false);
    }
  };

  // Los conteos son del mes completo: con búsqueda u otros filtros no cuadrarían con la tabla.
  const contar = Boolean(stats && mes && !query && !metodo && !cobrador && !prestamo);
  const tabs = useMemo(() => {
    const b = stats?.by_status;
    const total = b ? b.completed + b.pending + b.failed + b.reversed + b.cancelled : undefined;
    return [
      { id: 'todos', label: 'Todos', count: contar ? total : undefined },
      { id: 'completed', label: 'Completados', count: contar ? b?.completed : undefined },
      { id: 'pending', label: 'Pendientes', count: contar ? b?.pending : undefined },
      { id: 'failed', label: 'Fallidos', count: contar ? b?.failed : undefined },
      { id: 'reversed', label: 'Revertidos', count: contar ? b?.reversed : undefined },
    ];
  }, [stats, contar]);

  const nMes = nombreMes(mesStats);
  const kpis: KpiItem[] = useMemo(() => {
    const labels = ['Cobrado hoy', `Cobrado · ${nMes}`, `Mora cobrada · ${nMes}`, 'Método más usado', `Revertidos · ${nMes}`];
    if (!stats) {
      const hint = statsError ? 'No se pudieron cargar las cifras' : 'Cargando…';
      return labels.map((label) => ({ label, value: '—', hint }));
    }
    const [primero, segundo] = stats.methods;
    const pct = (v: string) => `${Math.round(Number(v))}%`;
    return [
      {
        label: labels[0],
        value: <MontosPorMoneda montos={stats.today.amount} corto />,
        hint: `${plural(stats.today.count, 'pago', 'pagos')} · ${stats.today.field_count.toLocaleString('es-DO')} en campo`,
      },
      {
        label: labels[1],
        value: <MontosPorMoneda montos={stats.month.amount} corto />,
        hint: plural(stats.month.count, 'pago', 'pagos'),
      },
      {
        label: labels[2],
        value: <MontosPorMoneda montos={stats.month.late_fee_amount} corto />,
        hint: plural(stats.month.late_fee_installments, 'cuota con recargo', 'cuotas con recargo'),
      },
      {
        label: labels[3],
        value: primero ? PAYMENT_METHOD_LABEL[primero.method] ?? primero.method : '—',
        hint: primero
          ? `${pct(primero.pct)}${
              segundo ? ` · ${(PAYMENT_METHOD_LABEL[segundo.method] ?? segundo.method).toLowerCase()} ${pct(segundo.pct)}` : ''
            }`
          : 'sin pagos este mes',
      },
      {
        label: labels[4],
        value: stats.reversed_month.count.toLocaleString('es-DO'),
        tone: stats.reversed_month.count > 0 ? 'overdue' : undefined,
        hint: stats.reversed_month.count > 0 ? (
          <>
            <MontosPorMoneda montos={stats.reversed_month.amount} /> · con motivo
          </>
        ) : (
          'ninguno'
        ),
      },
    ];
  }, [stats, statsError, nMes]);

  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const desde = count === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const hasta = Math.min(page * PAGE_SIZE, count);
  const filtrado = Boolean(query || metodo || cobrador || prestamo || tab !== 'todos');
  const sumaVisible = useMemo(() => {
    const suma = sumarPorMoneda(
      rows.filter((p) => !SIN_EFECTO.includes(p.status)),
      (p) => p.currency,
      (p) => p.amount,
    );
    return Object.fromEntries(Object.entries(suma).map(([m, v]) => [m, Math.round(Number(v) * 100) / 100]));
  }, [rows]);

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <PageHeader
          eyebrow={<>Operación &nbsp;—&nbsp; todos los cobros registrados en caja y en campo</>}
          title="Pagos"
          subtitle={
            stats ? (
              <>
                Hoy {stats.today.count === 1 ? 'entró' : 'entraron'} <span className="cf-mono">{stats.today.count.toLocaleString('es-DO')}</span>{' '}
                {stats.today.count === 1 ? 'pago' : 'pagos'} por <span className="cf-mono"><MontosPorMoneda montos={stats.today.amount} /></span>. Cada pago se
                reparte entre mora, interés y capital según el orden que tiene configurado la financiera.
              </>
            ) : undefined
          }
          actions={
            <>
              <button type="button" className="cf-btn cf-btn--secondary" onClick={() => void exportar()} disabled={exportando}>
                <Download aria-hidden="true" />
                {exportando ? 'Exportando…' : 'Exportar'}
              </button>
              {can('payments.create') ? (
                <Link href="/payments/new" className="cf-btn cf-btn--primary">
                  <Plus aria-hidden="true" />
                  Registrar pago
                </Link>
              ) : null}
            </>
          }
        />

        <div className="py-6 cf-rule-b">
          <KpiStrip items={kpis} />
        </div>

        <div className="mt-6 min-w-0 max-w-full overflow-x-auto">
          <StatusTabs label="Estado del pago" tabs={tabs} value={tab} onChange={(id) => cambiar(() => setTab(id as Tab))} />
        </div>

        <div className="cf-loans-toolbar">
          <label className="cf-customers-search">
            <Search aria-hidden="true" />
            <span className="sr-only">Buscar pagos</span>
            <input
              type="search"
              className="cf-input"
              placeholder="Recibo, cliente, préstamo o referencia"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="cf-pay-filters">
            <select
              className="cf-select"
              aria-label="Método"
              value={metodo}
              onChange={(e) => cambiar(() => setMetodo(e.target.value))}
            >
              <option value="">Todos los métodos</option>
              {Object.entries(PAYMENT_METHOD_LABEL).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            <input
              type="month"
              className="cf-select cf-pay-month"
              aria-label="Mes"
              title="Vacío para ver todo el historial"
              value={mes}
              onChange={(e) => cambiar(() => setMes(e.target.value))}
            />
            {verEquipo ? (
              <select
                className="cf-select"
                aria-label="Cobró"
                value={cobrador}
                onChange={(e) => cambiar(() => setCobrador(e.target.value))}
              >
                <option value="">Cualquier cobrador</option>
                {cobradores.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.nombre}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        </div>

        {prestamo ? (
          <p className="pb-4 text-[12px] text-sage-600">
            Sólo los pagos de un préstamo.{' '}
            <Link href="/payments" className="cf-link-btn">
              Ver todos
            </Link>
          </p>
        ) : null}

        {error ? (
          <div role="alert" className="cf-empty">
            <p className="cf-empty__title">No se pudieron cargar los pagos</p>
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
              className="cf-pay-table"
              sort={sort}
              onSortChange={(next) => cambiar(() => setSort(next))}
              footer={
                rows.length > 0 ? (
                  <tr className="cf-table__totals">
                    <td colSpan={6} className="text-[12px] text-sage-600">
                      {rows.length.toLocaleString('es-DO')} de {plural(count, 'pago', 'pagos')} · suma visible sin revertidos, anulados ni fallidos
                    </td>
                    <td className="cf-num cf-amount"><MontosPorMoneda montos={sumaVisible} decimales={2} /></td>
                    <td />
                  </tr>
                ) : undefined
              }
              empty={
                loading ? (
                  <p className="py-10 text-center text-[13px] text-sage-600">Cargando pagos…</p>
                ) : (
                  <div className="cf-empty">
                    <Receipt aria-hidden="true" />
                    <p className="cf-empty__title">{filtrado ? 'Ningún pago coincide' : 'No hay pagos en este periodo'}</p>
                    <p className="cf-empty__text">
                      {filtrado
                        ? 'Pruebe con otra búsqueda, otro filtro u otra pestaña.'
                        : 'Elija otro mes o deje el mes vacío para ver todo el historial.'}
                    </p>
                  </div>
                )
              }
            />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 py-5 cf-rule-t">
          <span className="cf-pay-legend">
            <span>
              <i className="pay-dot pay-bar__mora" aria-hidden="true" />
              Mora
            </span>
            <span>
              <i className="pay-dot pay-bar__int" aria-hidden="true" />
              Interés
            </span>
            <span>
              <i className="pay-dot pay-bar__cap" aria-hidden="true" />
              Capital
            </span>
          </span>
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
