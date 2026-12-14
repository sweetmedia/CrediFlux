import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Plus } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { PageHeader } from '@/components/cf/PageHeader';
import { KpiStrip, type KpiItem } from '@/components/cf/KpiStrip';
import { PeriodTabs } from '@/components/cf/PeriodTabs';
import { SelectorMoneda } from '@/components/cf/SelectorMoneda';
import { AlertList, type AlertItem } from '@/components/cf/AlertList';
import { BarChart } from '@/components/cf/charts/BarChart';
import { HBars } from '@/components/cf/charts/HBars';
import { aNumero } from '@/components/cf/charts/numbers';
import { DataTable } from '@/components/ui/data-table';
import { ErrorState } from '@/components/ui/error-state';
import { dashboardAPI } from '@/lib/api/loans';
import { getApiErrorMessage } from '@/lib/api/client';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useConfig } from '@/lib/contexts/ConfigContext';
import { useCan } from '@/lib/permissions';
import { formatMontos, ordenarMontos, type Montos } from '@/lib/utils/montos';
import { simboloMoneda } from '@/lib/utils/currency';
import type { DashboardAntiguedad, DashboardSolicitud, DashboardTramo, ManagerDashboard, ManagerPeriod } from '@/types';
import { amount, money } from '../customers/format';
import {
  Alternar,
  capital,
  Como,
  cuenta,
  CuotasHoy,
  eyebrow as encabezado,
  hoyLocal,
  MESES,
  MESES_CORTO,
  mesNombre,
  partes,
  pct,
  saludo,
  Seccion,
  prestamosYClientes,
} from './comun';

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

// --- Formatos -------------------------------------------------------------------------

/** «2026-12» → «dic» (eje) y «dic 2026» (tabla). */
const mesCorto = (mes: string) => MESES_CORTO[Number(mes.slice(5, 7)) - 1] ?? mes;
const mesLargo = (mes: string) => `${mesCorto(mes)} ${mes.slice(0, 4)}`;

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
    header: 'Monto',
    accessorFn: (s) => aNumero(s.monto),
    meta: { type: 'num' },
    cell: ({ row }) => <span className="cf-amount">{money(row.original.monto, row.original.moneda, 2)}</span>,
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

/** Las columnas de la tabla de antigüedad: el saldo va en la moneda elegida del tablero. */
const columnasAntiguedad = (moneda: string): ColumnDef<DashboardAntiguedad, any>[] => [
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
    header: 'Saldo',
    accessorFn: (t) => aNumero(t.saldo),
    meta: { type: 'num' },
    cell: ({ row }) => <span className="cf-amount">{money(row.original.saldo, moneda, 2)}</span>,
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

/** `alternar`: enlace a Cobranza para quien puede ver los dos dashboards. */
export default function Gerencia({ alternar }: { alternar?: { label: string; href: string } }) {
  const monedaDefecto = useConfig().config.currency;
  const { user } = useAuth();
  const can = useCan();
  const [period, setPeriod] = useState<ManagerPeriod>('month');
  // Moneda elegida por el usuario; sin elegir no se manda `?moneda` y el servidor abre en la que tenga datos
  // (la config puede no haber cargado aún y traer la moneda por defecto de reemplazo).
  const [elegida, setElegida] = useState<string | undefined>(undefined);

  const query = useQuery({
    queryKey: ['dashboard', 'manager', period, elegida],
    queryFn: () => dashboardAPI.getManager(period, elegida),
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  const moneda = elegida ?? data?.moneda ?? monedaDefecto;

  const ahora = data?.generado ?? hoyLocal();
  const hora = Number(ahora.slice(11, 13));
  const { m } = partes(ahora);
  const eyebrow = encabezado(ahora, 'Gerencia');
  const horaDatos = ahora.slice(11, 16);
  const mesActual = MESES[m - 1];

  // El tablero de mora pide collections.view: sin él no se enlaza.
  const veMora = can('collections.view');
  const atencion = useMemo(() => (data ? itemsAtencion(data, veMora, monedaDefecto) : []), [data, veMora, monedaDefecto]);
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
              <SelectorMoneda monedas={data?.monedas ?? []} value={moneda} onChange={setElegida} />
              <Alternar alternar={alternar} />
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
                link={data.mora_sin_gestion && veMora ? { label: 'Préstamos en mora', href: '/loans/overdue' } : undefined}
              >
                {atencion.length > 0 ? <AlertList items={atencion} /> : <p className="db-nada">Nada que decidir ahora.</p>}
              </Seccion>
            ) : null}
            {data.cuotas_hoy ? <GestionHoy cuotas={data.cuotas_hoy} moneda={data.moneda} /> : null}
            {data.programado_vs_cobrado || data.antiguedad || data.par || data.recaudado_vs_desembolsado ? (
              <Analisis data={data} hoy={ahora} veMora={veMora} />
            ) : null}
          </div>
        )}
      </div>
    </main>
  );
}

// --- 01 Salud de la cartera -----------------------------------------------------------

/** Total de la cartera, una moneda por segmento en el mismo formato grande («RD$ 12,450,000.00 · US$ 3,000.00»). */
function HeroMontos({ montos, defecto }: { montos: Montos; defecto: string }) {
  const filas = Object.entries(ordenarMontos(montos, defecto)).filter(([, v]) => aNumero(v) !== 0);
  const partesMonto = filas.length ? filas : ([[defecto, 0]] as [string, string | number][]);
  return (
    <>
      {partesMonto.map(([code, valor], i) => {
        const [entero, decimales] = amount(valor, 2).split('.');
        return (
          <span key={code}>
            {i > 0 ? <span className="db-hero__dec"> · </span> : null}
            <span className="db-hero__cur">{simboloMoneda(code)}</span>{' '}
            <span className="db-hero__num">
              {entero}
              <span className="db-hero__dec">.{decimales}</span>
            </span>
          </span>
        );
      })}
    </>
  );
}

function SaludCartera({ data, horaDatos, mesActual }: { data: ManagerDashboard; horaDatos: string; mesActual: string }) {
  const monedaDefecto = useConfig().config.currency;
  const moneda = data.moneda;
  const cartera = data.cartera!;
  // El PAR y la antigüedad son de la cartera de `moneda`; el encabezado totaliza todas las monedas.
  const bruta = amount(cartera.bruta[moneda] ?? 0, 2);
  // Con varias monedas, los indicadores de una moneda dicen cuál es.
  const enMoneda = data.monedas.length > 1 ? ` · ${simboloMoneda(moneda)}` : '';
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
      label: `PAR30 · cartera en riesgo${enMoneda}`,
      value: pct(par30.pct),
      tone: aNumero(par30.pct) >= 5 ? 'overdue' : 'default',
      hint: (
        <span>
          {money(par30.saldo, moneda)} · {prestamosYClientes(par30.prestamos, par30.clientes)}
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
      label: `Eficiencia de cobro · ${palabraPeriodo(data.periodo)}${enMoneda}`,
      value: pct(ef.pct),
      hint:
        ef.pct === null ? (
          <span>Sin cuotas exigibles en el periodo</span>
        ) : (
          <span>
            {money(ef.cobrado, moneda)} de {amount(ef.exigible, 2)} exigible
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
            <HeroMontos montos={cartera.bruta} defecto={monedaDefecto} />
          </div>
          <div className="db-hero__meta">
            <span>{prestamosYClientes(cartera.prestamos, cartera.clientes)}</span>
          </div>
          <details className="db-how">
            <summary>¿Cómo se calcula?</summary>
            <div className="db-how__body">
              <Como formula={`Σ capital pendiente = ${formatMontos(cartera.bruta, monedaDefecto, { decimales: 2 })}`}>
                Capital pendiente de todos los préstamos desembolsados y con saldo, sin intereses ni mora por cobrar.
              </Como>
            </div>
          </details>
        </div>
        {tramos.length ? (
          <div>
            <div className="db-hero__agehead">
              <span className="cf-kpi__label">Antigüedad del saldo{enMoneda}</span>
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

function itemsAtencion(data: ManagerDashboard, veMora: boolean, monedaDefecto: string): AlertItem[] {
  const items: AlertItem[] = [];
  const sol = data.solicitudes;
  if (sol && sol.cantidad > 0) {
    const primera = sol.filas[0];
    items.push({
      severity: 'urgente',
      title: `${cuenta(sol.cantidad, 'solicitud por aprobar', 'solicitudes por aprobar')} · ${formatMontos(sol.monto, monedaDefecto, { decimales: 2 })}`,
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
      title: `${prestamosYClientes(mora.cantidad, mora.de_clientes)} en mora +30 sin gestión en 7 días`,
      href: veMora ? '/loans/overdue' : undefined,
      text: (
        <>
          {peor ? (
            <>
              El de más atraso: {peor.cliente} <span className="db-mono">{peor.numero}</span>, {cuenta(peor.dias_atraso, 'día', 'días')}{' '}
              y <span className="db-mono">{money(peor.vencido, peor.moneda ?? monedaDefecto)}</span> vencido.
            </>
          ) : null}
        </>
      ),
      actions: [
        ...(veMora ? [{ label: mora.cantidad === 1 ? 'Ver el préstamo en mora' : `Ver los ${mora.cantidad}`, href: '/loans/overdue' }] : []),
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

function GestionHoy({ cuotas, moneda }: { cuotas: NonNullable<ManagerDashboard['cuotas_hoy']>; moneda: string }) {
  return (
    <Seccion
      id="s03"
      num="03"
      title="Gestión de hoy"
      question="¿Qué está pasando hoy en caja?"
      link={{ label: 'Mesa de cobranza', href: '/collections' }}
    >
      <CuotasHoy cuotas={cuotas} id="t-cobro" titulo="Cobro del día" medidor="Cuotas de hoy" moneda={moneda} />
    </Seccion>
  );
}

// --- 04 Análisis ----------------------------------------------------------------------

function Analisis({ data, hoy, veMora }: { data: ManagerDashboard; hoy: string; veMora: boolean }) {
  const moneda = data.moneda;
  const meses = data.programado_vs_cobrado ?? [];
  const programado = meses.reduce((s, r) => s + aNumero(r.programado), 0);
  const cobrado = meses.reduce((s, r) => s + aNumero(r.cobrado), 0);
  const ultimo = meses[meses.length - 1];
  const rango = meses.length ? `${mesNombre(`${meses[0].mes}-01`)} ${meses[0].mes.slice(0, 4)} – ${mesNombre(`${ultimo.mes}-01`)} ${ultimo.mes.slice(0, 4)}` : '';
  const formatoDinero = (v: number) => money(v, moneda);
  const columnas = useMemo(() => columnasAntiguedad(moneda), [moneda]);

  const tramos = data.antiguedad ?? [];
  const totalTramos = tramos.reduce((s, t) => s + t.prestamos, 0);
  // Total de la tabla = suma de sus filas (en centavos y décimas para no arrastrar redondeos de coma flotante).
  const saldoTramos = tramos.reduce((s, t) => s + Math.round(aNumero(t.saldo) * 100), 0) / 100;
  const pctTramos = tramos.reduce((s, t) => s + Math.round(aNumero(t.pct) * 10), 0) / 10;
  const tipos = data.por_tipo ?? [];
  const totalTipos = tipos.reduce((s, t) => s + aNumero(t.saldo), 0);
  const rvd = data.recaudado_vs_desembolsado;
  const neto = rvd ? aNumero(rvd.neto) : 0;

  return (
    <Seccion
      id="s04"
      num="04"
      title="Análisis"
      question={`¿Hacia dónde va? · tendencia de 12 meses y composición${data.monedas.length > 1 ? ` · en ${simboloMoneda(moneda)}` : ''}`}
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
              <div className="db-sum__v">{money(programado, moneda)}</div>
            </div>
            <div>
              <div className="cf-kpi__label">Cobrado 12 meses</div>
              <div className="db-sum__v">{money(cobrado, moneda)}</div>
            </div>
            <div>
              <div className="cf-kpi__label">Eficiencia 12 meses</div>
              <div className="db-sum__v">{programado > 0 ? pct((cobrado / programado) * 100) : '—'}</div>
            </div>
          </div>
          <p className="db-note">
            El programado de cada mes son sus cuotas (con la mora generada y sin lo condonado); el cobrado, todos los pagos que
            entraron ese mes, también los adelantos y los saldos anticipados. Por eso un mes puede pasar del 100 % y no coincide con
            la «Eficiencia de cobro».
          </p>
          {ultimo?.parcial ? (
            <p className="db-note">
              * {capital(mesNombre(`${ultimo.mes}-01`))} al día {partes(hoy).d}: cuotas que vencen hasta hoy y lo cobrado hasta hoy.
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
                  columns={columnas}
                  data={tramos}
                  className="cf-table--dense"
                  footer={
                    <tr>
                      <td className="font-medium">Total</td>
                      <td className="cf-num cf-mono font-medium">{totalTramos.toLocaleString('es-DO')}</td>
                      <td className="cf-num cf-amount">{money(saldoTramos, moneda, 2)}</td>
                      <td className="cf-num cf-mono font-medium">{saldoTramos > 0 ? pctTramos.toFixed(1) : '—'}</td>
                    </tr>
                  }
                />
              </div>
              {tipos.length ? (
                <>
                  <div className="db-sublabel">Por tipo · préstamos · saldo</div>
                  <ul className="db-list" aria-label="Cartera por tipo de préstamo">
                    {tipos.map((t) => (
                      <li className="db-type" key={t.tipo}>
                        <span>{t.etiqueta}</span>
                        <span className="db-type__bar" aria-hidden="true">
                          <span style={{ width: `${totalTipos > 0 ? (aNumero(t.saldo) / totalTipos) * 100 : 0}%` }} />
                        </span>
                        <span className="db-type__n">{t.prestamos.toLocaleString('es-DO')}</span>
                        <span className="db-type__a">{money(t.saldo, moneda, 2)}</span>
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
                  {veMora ? (
                    <Link href="/loans/overdue" className="db-link db-link--sm">
                      Mora →
                    </Link>
                  ) : null}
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
                      value: money(p.saldo, moneda, 2),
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
                  {data.cartera ? ` de ${money(data.cartera.bruta[moneda] ?? 0, moneda, 2)}` : ''}.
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
                    { label: 'Recaudado', value: money(rvd.recaudado, moneda, 2), sub: 'cuotas cobradas', pct: rvd.recaudado, tone: 'forest' },
                    {
                      label: 'Desembolsado',
                      value: money(rvd.desembolsado, moneda, 2),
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
                    {money(Math.abs(neto), moneda, 2)}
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
