import { useMemo, useState, type ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Plus } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { PageHeader } from '@/components/cf/PageHeader';
import { KpiStrip, type KpiItem } from '@/components/cf/KpiStrip';
import { PeriodTabs } from '@/components/cf/PeriodTabs';
import { AlertList, type AlertItem } from '@/components/cf/AlertList';
import { BarChart } from '@/components/cf/charts/BarChart';
import { HBars } from '@/components/cf/charts/HBars';
import { aNumero } from '@/components/cf/charts/numbers';
import { DataTable } from '@/components/ui/data-table';
import { ErrorState } from '@/components/ui/error-state';
import { dashboardAPI } from '@/lib/api/loans';
import { getApiErrorMessage } from '@/lib/api/client';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';
import type { DashboardAntiguedad, DashboardSolicitud, DashboardTramo, ManagerDashboard, ManagerPeriod } from '@/types';
import { amount, money } from '../customers/format';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MESES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

const PERIODOS: { value: ManagerPeriod; label: string }[] = [
  { value: 'today', label: 'Hoy' },
  { value: 'month', label: 'Mes' },
  { value: 'quarter', label: 'Trimestre' },
];

const TRAMO: Record<DashboardTramo, { label: string; tone: string }> = {
  al_dia: { label: 'Al día', tone: 'forest' },
  '1_30': { label: '1–30 días', tone: 'sage' },
  '31_60': { label: '31–60 días', tone: 'flame-soft' },
  '61_90': { label: '61–90 días', tone: 'flame' },
  '90_mas': { label: 'Más de 90 días', tone: 'flame-strong' },
};

const FILAS_COBRO = 8;

// --- Formatos -------------------------------------------------------------------------

/** «2.3 %»; sin base, «—». */
function pct(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—';
  return `${aNumero(v).toFixed(1)} %`;
}

function cuenta(n: number, uno: string, varios: string): string {
  return `${n.toLocaleString('es-DO')} ${n === 1 ? uno : varios}`;
}

/** Fecha «YYYY-MM-DD» sin pasar por la zona del navegador. */
function partes(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return { y, m, d };
}

function diaSemana(iso: string): string {
  const { y, m, d } = partes(iso);
  return DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** «2026-12» → «dic» (eje) y «dic 2026» (tabla). */
const mesCorto = (mes: string) => MESES_CORTO[Number(mes.slice(5, 7)) - 1] ?? mes;
const mesLargo = (mes: string) => `${mesCorto(mes)} ${mes.slice(0, 4)}`;
const mesNombre = (iso: string) => MESES[partes(iso).m - 1] ?? '';
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

function hoyLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(
    d.getHours(),
  ).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function saludo(hora: number): string {
  if (hora < 12) return 'Buenos días';
  if (hora < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

/** Palabra del periodo para las etiquetas de KPI: «hoy», «diciembre», «trimestre». */
function palabraPeriodo(p: ManagerDashboard['periodo']): string {
  if (p.clave === 'today') return 'hoy';
  if (p.clave === 'quarter') return 'trimestre';
  return mesNombre(p.inicio);
}

/** «diciembre al día 5», «oct – dic al 5 dic», «hoy». */
function rangoPeriodo(p: ManagerDashboard['periodo'], hoy: string): string {
  if (p.clave === 'today') return 'hoy';
  const h = partes(hoy);
  if (p.clave === 'month') return `${mesNombre(p.inicio)} al día ${h.d}`;
  const ini = partes(p.inicio);
  const fin = partes(p.fin);
  return `${MESES_CORTO[ini.m - 1]} – ${MESES_CORTO[fin.m - 1]} al ${h.d} ${MESES_CORTO[h.m - 1]}`;
}

function espera(dias: number): string {
  if (dias <= 0) return 'hoy';
  return cuenta(dias, 'día', 'días');
}

// --- Piezas ---------------------------------------------------------------------------

function Seccion({
  id,
  num,
  title,
  question,
  link,
  children,
}: {
  id: string;
  num: string;
  title: string;
  question: ReactNode;
  link?: { label: string; href: string };
  children: ReactNode;
}) {
  return (
    <section className="db-sec" aria-labelledby={id}>
      <div className="db-sec__head">
        <div className="db-sec__lead">
          <span className="db-sec__num bg-sun-500" aria-hidden="true">
            {num}
          </span>
          <div>
            <h2 className="db-sec__title" id={id}>
              {title}
            </h2>
            <p className="db-sec__q">{question}</p>
          </div>
        </div>
        {link ? (
          <Link href={link.href} className="db-link">
            {link.label} →
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function Como({ children, formula }: { children: ReactNode; formula?: ReactNode }) {
  return (
    <>
      {children}
      {formula ? <span className="db-how__f">{formula}</span> : null}
    </>
  );
}

/** Barra de antigüedad (5 tramos) en tonos de al día → mora. */
function BarraAntiguedad({ tramos, label }: { tramos: DashboardAntiguedad[]; label?: string }) {
  return (
    <div className="db-age" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {tramos.map((t) => (
        <span key={t.tramo} className={`db-tone--${TRAMO[t.tramo].tone}`} style={{ width: `${aNumero(t.pct)}%` }} />
      ))}
    </div>
  );
}

const COLUMNAS_SOLICITUD: ColumnDef<DashboardSolicitud, any>[] = [
  {
    id: 'solicitud',
    header: 'Solicitud',
    accessorKey: 'numero',
    cell: ({ row }) => (
      <>
        <Link href={`/loans/${row.original.loan_id}`} className="cf-mono font-medium hover:underline">
          {row.original.numero}
        </Link>
        <span className="cf-table__sub">{row.original.tipo}</span>
      </>
    ),
  },
  {
    id: 'cliente',
    header: 'Cliente',
    accessorKey: 'cliente',
    cell: ({ row }) => (
      <>
        {row.original.cliente}
        <span className="cf-table__sub">{row.original.oficial ? `Oficial: ${row.original.oficial}` : 'Sin oficial'}</span>
      </>
    ),
  },
  {
    id: 'monto',
    header: 'Monto RD$',
    accessorFn: (s) => aNumero(s.monto),
    meta: { type: 'num' },
    cell: ({ row }) => <span className="cf-amount">{amount(row.original.monto, 2)}</span>,
  },
  {
    id: 'espera',
    header: 'Espera',
    accessorKey: 'espera',
    meta: { type: 'num' },
    cell: ({ row }) => (
      <span className={`cf-mono${row.original.espera >= 2 ? ' db-late' : ''}`}>{espera(row.original.espera)}</span>
    ),
  },
  {
    id: 'accion',
    header: () => <span className="sr-only">Acción</span>,
    meta: { sortable: false, type: 'num' },
    cell: ({ row }) => (
      <Link href={`/loans/${row.original.loan_id}`} className="cf-btn cf-btn--secondary cf-btn--sm">
        Revisar
      </Link>
    ),
  },
];

const COLUMNAS_ANTIGUEDAD: ColumnDef<DashboardAntiguedad, any>[] = [
  {
    id: 'tramo',
    header: 'Antigüedad',
    // Ordena por el orden de los tramos (al día → más de 90), no alfabético.
    accessorFn: (t) => Object.keys(TRAMO).indexOf(t.tramo),
    cell: ({ row }) => (
      <span className="db-tramo">
        <i className={`db-tone--${TRAMO[row.original.tramo].tone}`} aria-hidden="true" />
        {TRAMO[row.original.tramo].label}
      </span>
    ),
  },
  { id: 'prestamos', header: 'Préstamos', accessorKey: 'prestamos', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{(getValue() as number).toLocaleString('es-DO')}</span> },
  {
    id: 'saldo',
    header: 'Saldo RD$',
    accessorFn: (t) => aNumero(t.saldo),
    meta: { type: 'num' },
    cell: ({ row }) => <span className="cf-amount">{amount(row.original.saldo, 2)}</span>,
  },
  {
    id: 'pct',
    header: '%',
    accessorFn: (t) => aNumero(t.pct),
    meta: { type: 'num' },
    cell: ({ row }) => <span className="cf-mono">{aNumero(row.original.pct).toFixed(1)}</span>,
  },
];

// --- Página ---------------------------------------------------------------------------

export default function Gerencia() {
  const { user } = useAuth();
  const can = useCan();
  const [period, setPeriod] = useState<ManagerPeriod>('month');

  const query = useQuery({
    queryKey: ['dashboard', 'manager', period],
    queryFn: () => dashboardAPI.getManager(period),
    placeholderData: keepPreviousData,
  });
  const data = query.data;

  const ahora = data?.generado ?? hoyLocal();
  const hora = Number(ahora.slice(11, 13));
  const { d, m, y } = partes(ahora);
  const eyebrow = `${diaSemana(ahora)} ${d} ${MESES_CORTO[m - 1]} ${y} — Gerencia`;
  const horaDatos = ahora.slice(11, 16);
  const mesActual = MESES[m - 1];

  const atencion = useMemo(() => (data ? itemsAtencion(data) : []), [data]);
  const hayAtencion = !!data && ('solicitudes' in data || 'mora_sin_gestion' in data || 'promesas' in data);

  const par30 = data?.par?.['30'];
  const resumen = data ? (
    <>
      {saludo(hora)}
      {user?.first_name ? `, ${user.first_name}` : ''}.
      {par30 && par30.pct !== null ? (
        <>
          {' '}PAR30 en <span className="db-mono db-strong">{pct(par30.pct)}</span>.
        </>
      ) : null}
      {hayAtencion ? (
        atencion.length > 0 ? (
          <>
            {' '}
            <a href="#s02" className="db-link">
              {atencion.length === 1 ? '1 asunto requiere tu atención' : `${atencion.length} asuntos requieren tu atención`}
            </a>
            .
          </>
        ) : (
          ' No hay asuntos pendientes de decisión.'
        )
      ) : null}
    </>
  ) : undefined;

  return (
    <main className="cf-root cf-screen db-page min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <PageHeader
          eyebrow={eyebrow}
          title="Dashboard"
          subtitle={resumen}
          actions={
            <>
              <PeriodTabs
                label="Periodo de los indicadores"
                options={PERIODOS}
                value={period}
                onChange={(v) => setPeriod(v as ManagerPeriod)}
              />
              {can('loans.view') ? (
                <Link href="/collections/reports/cartera" className="cf-btn cf-btn--secondary">
                  Reporte de cartera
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

        {query.isError && !data ? (
          <div className="mt-8">
            <ErrorState
              variant="page"
              title="No se pudo cargar el dashboard"
              message={getApiErrorMessage(query.error, 'Revisa tu conexión e inténtalo de nuevo.')}
              onRetry={async () => {
                await query.refetch();
              }}
            />
          </div>
        ) : !data ? (
          <p className="db-loading" role="status">
            Cargando indicadores…
          </p>
        ) : (
          <div className={query.isFetching && query.isPlaceholderData ? 'db-stale' : undefined} aria-busy={query.isFetching}>
            {data.cartera ? (
              <SaludCartera data={data} horaDatos={horaDatos} mesActual={mesActual} />
            ) : null}
            {hayAtencion ? (
              <Seccion
                id="s02"
                num="02"
                title="Requiere atención"
                question={`¿Qué necesita una decisión tuya hoy? · ${atencion.length === 0 ? 'ningún asunto' : cuenta(atencion.length, 'asunto', 'asuntos')}`}
                link={data.mora_sin_gestion ? { label: 'Préstamos en mora', href: '/loans/overdue' } : undefined}
              >
                {atencion.length > 0 ? <AlertList items={atencion} /> : <p className="db-nada">Nada que decidir ahora.</p>}
              </Seccion>
            ) : null}
            {data.cuotas_hoy ? <GestionHoy cuotas={data.cuotas_hoy} /> : null}
            {data.programado_vs_cobrado || data.antiguedad || data.par || data.recaudado_vs_desembolsado ? (
              <Analisis data={data} hoy={ahora} />
            ) : null}
          </div>
        )}
      </div>
    </main>
  );
}

// --- 01 Salud de la cartera -----------------------------------------------------------

function SaludCartera({ data, horaDatos, mesActual }: { data: ManagerDashboard; horaDatos: string; mesActual: string }) {
  const cartera = data.cartera!;
  const bruta = amount(cartera.bruta, 2);
  const [entero, decimales] = bruta.split('.');
  const tramos = data.antiguedad ?? [];
  const pctDe = (claves: DashboardTramo[]) =>
    tramos.filter((t) => claves.includes(t.tramo)).reduce((s, t) => s + aNumero(t.pct), 0);
  const alDia = pctDe(['al_dia']);
  const uno30 = pctDe(['1_30']);
  const mas30 = pctDe(['31_60', '61_90', '90_mas']);

  const kpis: KpiItem[] = [];
  const par30 = data.par?.['30'];
  if (par30) {
    kpis.push({
      label: 'PAR30 · cartera en riesgo',
      value: pct(par30.pct),
      tone: aNumero(par30.pct) >= 5 ? 'overdue' : 'default',
      hint: (
        <span>
          {money(par30.saldo)} · {cuenta(par30.prestamos, 'préstamo', 'préstamos')} de {cuenta(par30.clientes, 'cliente', 'clientes')}
        </span>
      ),
      how: (
        <Como formula={par30.pct !== null ? `${amount(par30.saldo, 2)} ÷ ${bruta} = ${pct(par30.pct)}` : undefined}>
          Capital pendiente de los préstamos con más de 30 días de atraso ÷ cartera bruta. Cuenta todo el capital pendiente del
          préstamo, no sólo la cuota vencida.
        </Como>
      ),
    });
  }
  const ef = data.eficiencia;
  if (ef) {
    kpis.push({
      label: `Eficiencia de cobro · ${palabraPeriodo(data.periodo)}`,
      value: pct(ef.pct),
      hint:
        ef.pct === null ? (
          <span>Sin cuotas exigibles en el periodo</span>
        ) : (
          <span>
            {money(ef.cobrado)} de {amount(ef.exigible, 2)} exigible
          </span>
        ),
      how: (
        <Como formula={ef.pct !== null ? `${amount(ef.cobrado, 2)} ÷ ${amount(ef.exigible, 2)} = ${pct(ef.pct)}` : undefined}>
          Cobrado ÷ exigible del periodo. Exigible = lo que se debía al inicio del periodo de las cuotas vencidas y de las que vencen
          hasta hoy; lo pagado antes del inicio lo reduce. Lo que se adelanta dentro del periodo cuenta como cobrado.
        </Como>
      ),
    });
    kpis.push({
      label: `Meta de cobro · ${mesActual}`,
      empty: {
        title: 'Define tu meta de cobro mensual',
        text: 'Con una meta verás aquí el avance del mes y lo que falta por cobrar cada día.',
        action: { label: 'Definir meta en Configuración', href: '/settings/loans' },
      },
      how: <Como>Cobrado del mes ÷ meta fijada por la gerencia. Mientras no haya una meta, este indicador queda vacío.</Como>,
    });
  }
  const clientes = data.clientes;
  if (clientes) {
    kpis.push({
      label: 'Clientes activos',
      value: clientes.activos.toLocaleString('es-DO'),
      delta:
        clientes.nuevos_mes > 0
          ? { text: `+${clientes.nuevos_mes.toLocaleString('es-DO')} en ${mesActual}`, tone: 'good' }
          : { text: `Ninguno nuevo en ${mesActual}`, tone: 'neutral' },
      hint: <span>con {cuenta(cartera.prestamos, 'préstamo activo', 'préstamos activos')}</span>,
      how: (
        <Como formula={`${cuenta(clientes.activos, 'cliente', 'clientes')} · ${cuenta(cartera.prestamos, 'préstamo', 'préstamos')}`}>
          Clientes con al menos un préstamo desembolsado y con saldo. Un cliente con dos préstamos cuenta una vez. Los nuevos son los
          de primer desembolso en el mes.
        </Como>
      ),
    });
  }

  return (
    <Seccion id="s01" num="01" title="Salud de la cartera" question={`¿Cómo está mi negocio? · datos de hoy a las ${horaDatos}`}>
      <div className="db-hero">
        <div>
          <div className="cf-kpi__label">Cartera bruta</div>
          <div className="db-hero__value">
            <span className="db-hero__cur">RD$</span>{' '}
            <span className="db-hero__num">
              {entero}
              <span className="db-hero__dec">.{decimales}</span>
            </span>
          </div>
          <div className="db-hero__meta">
            <span>
              <span className="db-mono db-strong">{cartera.prestamos.toLocaleString('es-DO')}</span>{' '}
              {cartera.prestamos === 1 ? 'préstamo' : 'préstamos'} ·{' '}
              <span className="db-mono db-strong">{cartera.clientes.toLocaleString('es-DO')}</span>{' '}
              {cartera.clientes === 1 ? 'cliente' : 'clientes'}
            </span>
          </div>
          <details className="db-how">
            <summary>¿Cómo se calcula?</summary>
            <div className="db-how__body">
              <Como formula={`Σ capital pendiente = ${bruta}`}>
                Capital pendiente de todos los préstamos desembolsados y con saldo, sin intereses ni mora por cobrar.
              </Como>
            </div>
          </details>
        </div>
        {tramos.length ? (
          <div>
            <div className="db-hero__agehead">
              <span className="cf-kpi__label">Antigüedad del saldo</span>
              <a href="#s04" className="db-link db-link--sm">
                Composición →
              </a>
            </div>
            <BarraAntiguedad
              tramos={tramos}
              label={`${pct(alDia)} al día, ${pct(uno30)} con 1 a 30 días de atraso y ${pct(mas30)} con más de 30 días.`}
            />
            <div className="db-legend">
              <span>
                <i className="db-tone--forest" />
                Al día <b>{pct(alDia)}</b>
              </span>
              <span>
                <i className="db-tone--sage" />
                1–30 días <b>{pct(uno30)}</b>
              </span>
              <span>
                <i className="db-tone--flame" />
                Más de 30 días <b>{pct(mas30)}</b>
              </span>
            </div>
          </div>
        ) : null}
      </div>
      {kpis.length ? <KpiStrip items={kpis} className="db-kpis" /> : null}
    </Seccion>
  );
}

// --- 02 Requiere atención -------------------------------------------------------------

function itemsAtencion(data: ManagerDashboard): AlertItem[] {
  const items: AlertItem[] = [];
  const sol = data.solicitudes;
  if (sol && sol.cantidad > 0) {
    const primera = sol.filas[0];
    items.push({
      severity: 'urgente',
      title: `${cuenta(sol.cantidad, 'solicitud por aprobar', 'solicitudes por aprobar')} · ${money(sol.monto)}`,
      href: '/loans',
      text: primera ? (
        <>
          La más antigua espera {espera(sol.mas_antigua_dias ?? primera.espera)}: <span className="db-mono">{primera.numero}</span>{' '}
          {primera.cliente}.
        </>
      ) : (
        'Esperan tu aprobación.'
      ),
      detail: sol.filas.length ? (
        <div className="db-mini">
          <DataTable columns={COLUMNAS_SOLICITUD} data={sol.filas} className="cf-table--dense" initialSort={{ id: 'espera', desc: true }} />
        </div>
      ) : undefined,
      actions: [{ label: 'Revisar solicitudes', href: '/loans', primary: true }],
    });
  }
  const mora = data.mora_sin_gestion;
  if (mora && mora.cantidad > 0) {
    const peor = mora.peor;
    items.push({
      severity: 'urgente',
      title: `${cuenta(mora.cantidad, 'préstamo', 'préstamos')} en mora +30 sin gestión en 7 días`,
      href: '/loans/overdue',
      text: (
        <>
          {mora.de_clientes === 1 ? 'De 1 cliente.' : `De ${mora.de_clientes.toLocaleString('es-DO')} clientes.`}
          {peor ? (
            <>
              {' '}El de más atraso: {peor.cliente} <span className="db-mono">{peor.numero}</span>, {cuenta(peor.dias_atraso, 'día', 'días')}{' '}
              y <span className="db-mono">{money(peor.vencido)}</span> vencido.
            </>
          ) : null}
        </>
      ),
      actions: [
        { label: mora.cantidad === 1 ? 'Ver el préstamo en mora' : `Ver los ${mora.cantidad}`, href: '/loans/overdue' },
        ...(peor ? [{ label: `Abrir ${peor.numero}`, href: `/loans/${peor.loan_id}` }] : []),
      ],
    });
  }
  const prom = data.promesas;
  if (prom && (prom.rotas_ayer > 0 || prom.hoy > 0)) {
    const hoyTexto =
      prom.hoy > 0 ? `Hoy ${prom.hoy === 1 ? 'vence 1 promesa' : `vencen ${prom.hoy} promesas`}.` : 'Hoy no vence ninguna promesa.';
    items.push({
      severity: 'seguimiento',
      title:
        prom.rotas_ayer > 0
          ? `${cuenta(prom.rotas_ayer, 'promesa de pago rota', 'promesas de pago rotas')} ayer`
          : `Hoy ${prom.hoy === 1 ? 'vence 1 promesa de pago' : `vencen ${prom.hoy} promesas de pago`}`,
      href: '/collections',
      text: prom.rotas_ayer > 0 ? `Las lleva cobranza. ${hoyTexto}` : 'Ninguna se rompió ayer. Las lleva cobranza.',
      actions: [{ label: 'Mesa de cobranza', href: '/collections' }],
    });
  }
  return items;
}

// --- 03 Gestión de hoy ----------------------------------------------------------------

function GestionHoy({ cuotas }: { cuotas: NonNullable<ManagerDashboard['cuotas_hoy']> }) {
  const total = aNumero(cuotas.total);
  const avance = total > 0 ? Math.round((aNumero(cuotas.cobrado) / total) * 100) : 0;
  const filas = cuotas.filas.slice(0, FILAS_COBRO);
  return (
    <Seccion
      id="s03"
      num="03"
      title="Gestión de hoy"
      question="¿Qué está pasando hoy en caja?"
      link={{ label: 'Mesa de cobranza', href: '/collections' }}
    >
      <section className="db-today" aria-labelledby="t-cobro">
        <div className="db-panel__h">
          <h3 className="db-panel__t" id="t-cobro">
            Cobro del día
          </h3>
          <span className="db-panel__s">
            {cuotas.cuotas === 0
              ? 'Hoy no vence ninguna cuota'
              : `${cuenta(cuotas.cuotas, 'cuota vence', 'cuotas vencen')} hoy · ${cuenta(cuotas.cobradas, 'cobrada', 'cobradas')}`}
          </span>
        </div>
        {cuotas.cuotas > 0 ? (
          <div className="db-today__body">
            <div className="db-meter">
              <div className="db-meter__row">
                <span>
                  Cuotas de hoy · <b>{amount(cuotas.cobrado, 2)}</b> de <b>{amount(cuotas.total, 2)}</b>
                </span>
                <b>{avance} %</b>
              </div>
              <div
                className="db-meter__bar"
                role="progressbar"
                aria-label="Cuotas de hoy cobradas"
                aria-valuenow={avance}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span style={{ width: `${Math.min(avance, 100)}%` }} />
              </div>
              <p className="db-note">Lo cobrado de las cuotas que vencen hoy, en caja y en campo.</p>
            </div>
            <ul className="db-list">
              {filas.map((f) => (
                <li className="db-due" key={`${f.loan_id}-${f.numero}`}>
                  <Link href={`/loans/${f.loan_id}`} className="db-due__name">
                    {f.cliente}
                  </Link>
                  <span className="db-due__amt">{amount(f.monto, 2)}</span>
                  <span className="db-due__meta">{f.numero}</span>
                  {f.cobrada_a ? (
                    <span className="db-st db-st--ok">Cobrada {f.cobrada_a.slice(0, 5)}</span>
                  ) : (
                    <span className="db-st db-st--wait">Pendiente</span>
                  )}
                </li>
              ))}
              {cuotas.cuotas > filas.length ? (
                <li className="db-due db-due--more">
                  <Link href="/collections" className="db-link db-link--sm">
                    Ver las {cuotas.cuotas} en la mesa de cobranza →
                  </Link>
                </li>
              ) : null}
            </ul>
          </div>
        ) : null}
      </section>
    </Seccion>
  );
}

// --- 04 Análisis ----------------------------------------------------------------------

function Analisis({ data, hoy }: { data: ManagerDashboard; hoy: string }) {
  const meses = data.programado_vs_cobrado ?? [];
  const programado = meses.reduce((s, r) => s + aNumero(r.programado), 0);
  const cobrado = meses.reduce((s, r) => s + aNumero(r.cobrado), 0);
  const ultimo = meses[meses.length - 1];
  const rango = meses.length ? `${mesNombre(`${meses[0].mes}-01`)} ${meses[0].mes.slice(0, 4)} – ${mesNombre(`${ultimo.mes}-01`)} ${ultimo.mes.slice(0, 4)}` : '';
  const formatoDinero = (v: number) => money(v);

  const tramos = data.antiguedad ?? [];
  const totalTramos = tramos.reduce((s, t) => s + t.prestamos, 0);
  const tipos = data.por_tipo ?? [];
  const totalTipos = tipos.reduce((s, t) => s + aNumero(t.saldo), 0);
  const rvd = data.recaudado_vs_desembolsado;
  const neto = rvd ? aNumero(rvd.neto) : 0;

  return (
    <Seccion
      id="s04"
      num="04"
      title="Análisis"
      question="¿Hacia dónde va? · tendencia de 12 meses y composición"
      link={{ label: 'Centro de reportes', href: '/collections/reports' }}
    >
      {data.programado_vs_cobrado ? (
        <section aria-labelledby="a-trend">
          <div className="db-panel__h db-panel__h--open">
            <h3 className="db-panel__t db-panel__t--lg" id="a-trend">
              Cuotas programadas vs cobradas
            </h3>
            <span className="db-panel__s">{rango}</span>
          </div>
          <BarChart
            series={[
              { key: 'programado', label: 'Programado (cuotas del mes)', tone: 'sage' },
              { key: 'cobrado', label: 'Cobrado', tone: 'forest' },
            ]}
            data={meses as unknown as Record<string, string | number | boolean | null>[]}
            xKey="mes"
            xHeader="Mes"
            xFormat={mesCorto}
            xTitle={mesLargo}
            format={formatoDinero}
            partialKey="parcial"
            ariaLabel={`Cuotas programadas contra cobradas por mes, de ${rango}. En 12 meses se cobró ${
              programado > 0 ? pct((cobrado / programado) * 100) : '—'
            } de lo programado.`}
          />
          <div className="db-sum">
            <div>
              <div className="cf-kpi__label">Programado 12 meses</div>
              <div className="db-sum__v">{money(programado)}</div>
            </div>
            <div>
              <div className="cf-kpi__label">Cobrado 12 meses</div>
              <div className="db-sum__v">{money(cobrado)}</div>
            </div>
            <div>
              <div className="cf-kpi__label">Eficiencia 12 meses</div>
              <div className="db-sum__v">{programado > 0 ? pct((cobrado / programado) * 100) : '—'}</div>
            </div>
          </div>
          {ultimo?.parcial ? (
            <p className="db-note">
              * {capital(mesNombre(`${ultimo.mes}-01`))} al día {partes(hoy).d}: cuotas que vencen hasta hoy y lo cobrado hasta hoy. El
              programado de cada mes son sus cuotas (con la mora generada y sin lo condonado); el cobrado, lo que entró ese mes.
            </p>
          ) : null}
        </section>
      ) : null}

      {data.antiguedad || data.par || rvd ? (
        <div className="db-an">
          {data.antiguedad ? (
            <section aria-labelledby="a-comp">
              <div className="db-panel__h">
                <h3 className="db-panel__t" id="a-comp">
                  Composición de cartera
                </h3>
                <Link href="/loans" className="db-link db-link--sm">
                  Préstamos →
                </Link>
              </div>
              <p className="db-note">Saldo pendiente por antigüedad de atraso{tipos.length ? ' y por tipo de préstamo' : ''}.</p>
              <div className="db-comp__bar">
                <BarraAntiguedad tramos={tramos} />
              </div>
              <div className="db-mini db-mini--flat">
                <DataTable
                  columns={COLUMNAS_ANTIGUEDAD}
                  data={tramos}
                  className="cf-table--dense"
                  footer={
                    <tr>
                      <td className="font-medium">Total</td>
                      <td className="cf-num cf-mono font-medium">{totalTramos.toLocaleString('es-DO')}</td>
                      <td className="cf-num cf-amount">{data.cartera ? amount(data.cartera.bruta, 2) : '—'}</td>
                      <td className="cf-num cf-mono font-medium">100</td>
                    </tr>
                  }
                />
              </div>
              {tipos.length ? (
                <>
                  <div className="db-sublabel">Por tipo · préstamos · saldo RD$</div>
                  <ul className="db-list" aria-label="Cartera por tipo de préstamo">
                    {tipos.map((t) => (
                      <li className="db-type" key={t.tipo}>
                        <span>{t.etiqueta}</span>
                        <span className="db-type__bar" aria-hidden="true">
                          <span style={{ width: `${totalTipos > 0 ? (aNumero(t.saldo) / totalTipos) * 100 : 0}%` }} />
                        </span>
                        <span className="db-type__n">{t.prestamos.toLocaleString('es-DO')}</span>
                        <span className="db-type__a">{amount(t.saldo, 2)}</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </section>
          ) : null}
          <div className="db-an__side">
            {data.par ? (
              <section aria-labelledby="a-par">
                <div className="db-panel__h">
                  <h3 className="db-panel__t" id="a-par">
                    Cartera en riesgo
                  </h3>
                  <Link href="/loans/overdue" className="db-link db-link--sm">
                    Mora →
                  </Link>
                </div>
                <HBars
                  ariaLabel="Cartera en riesgo por días de atraso"
                  rows={(['30', '60', '90'] as const).map((k) => {
                    const p = data.par![k];
                    return {
                      label: (
                        <>
                          PAR{k}
                          <small>más de {k} días</small>
                        </>
                      ),
                      value: amount(p.saldo, 2),
                      sub: (
                        <>
                          <b>{pct(p.pct)}</b> · {cuenta(p.prestamos, 'préstamo', 'préstamos')}
                        </>
                      ),
                      pct: p.pct,
                      tone: k === '90' ? 'flame-strong' : 'flame',
                    };
                  })}
                />
                <p className="db-note">
                  Capital pendiente completo de los préstamos con ese atraso ÷ cartera bruta
                  {data.cartera ? ` de ${amount(data.cartera.bruta, 2)}` : ''}.
                </p>
              </section>
            ) : null}
            {rvd ? (
              <section aria-labelledby="a-flow">
                <div className="db-panel__h">
                  <h3 className="db-panel__t" id="a-flow">
                    Recaudado vs desembolsado
                  </h3>
                  <span className="db-panel__s">{rangoPeriodo(data.periodo, hoy)}</span>
                </div>
                <HBars
                  ariaLabel="Recaudado contra desembolsado en el periodo"
                  rows={[
                    { label: 'Recaudado', value: amount(rvd.recaudado, 2), sub: 'cuotas cobradas', pct: rvd.recaudado, tone: 'forest' },
                    {
                      label: 'Desembolsado',
                      value: amount(rvd.desembolsado, 2),
                      sub: cuenta(rvd.prestamos_nuevos, 'préstamo nuevo', 'préstamos nuevos'),
                      pct: rvd.desembolsado,
                      tone: 'sage',
                    },
                  ]}
                />
                <p className="db-note">
                  Neto{' '}
                  <span className="db-mono db-strong">
                    {neto > 0 ? '+' : neto < 0 ? '−' : ''}
                    {amount(Math.abs(neto), 2)}
                  </span>
                  : lo cobrado de cuotas menos el capital desembolsado en el periodo.
                </p>
              </section>
            ) : null}
          </div>
        </div>
      ) : null}
    </Seccion>
  );
}
