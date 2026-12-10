import { useMemo, useState, type ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Banknote, CalendarClock, MapPin, MessageCircle, Phone, Plus } from 'lucide-react';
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
import type { CollectionsDashboard, CollectionsPeriod, DashboardAlertaFila, DashboardColaFila } from '@/types';
import { formatMontos } from '@/lib/utils/montos';
import { simboloMoneda } from '@/lib/utils/currency';
import { money } from '../customers/format';
import {
  Alternar,
  Como,
  cuenta,
  CuotasHoy,
  diaSemana,
  eyebrow as encabezado,
  hoyLocal,
  MESES_CORTO,
  mesNombre,
  partes,
  pct,
  saludo,
  Seccion,
  prestamosYClientes,
} from './comun';

const PERIODOS: { value: CollectionsPeriod; label: string }[] = [
  { value: 'today', label: 'Hoy' },
  { value: 'week', label: 'Semana' },
  { value: 'month', label: 'Mes' },
];

const TRAMOS: Record<CollectionsDashboard['mora_por_tramo'][number]['tramo'], string> = {
  '1_30': '1–30',
  '31_60': '31–60',
  '61_90': '61–90',
  '90_mas': 'Más de 90',
};

const RESULTADO_VISITA: Record<string, string> = {
  no_answer: 'no lo encontró',
  not_reachable: 'no localizable',
  wrong_number: 'datos equivocados',
};

type Puede = (c: string) => boolean;

// --- Formatos -------------------------------------------------------------------------

/** Palabra del periodo para las etiquetas de KPI: «hoy», «semana», «diciembre». */
function palabraPeriodo(p: CollectionsDashboard['periodo']): string {
  if (p.clave === 'today') return 'hoy';
  if (p.clave === 'week') return 'semana';
  return mesNombre(p.inicio);
}

/** «5 dic». */
function diaMes(iso: string): string {
  const { d, m } = partes(iso);
  return `${d} ${MESES_CORTO[m - 1]}`;
}

/** «hoy», «ayer» o «3 dic». */
function cuando(iso: string, hoy: string): string {
  if (iso.slice(0, 10) === hoy.slice(0, 10)) return 'hoy';
  const h = partes(hoy);
  const ayer = new Date(Date.UTC(h.y, h.m - 1, h.d - 1)).toISOString().slice(0, 10);
  if (iso.slice(0, 10) === ayer) return 'ayer';
  return diaMes(iso);
}

/** «1–5 dic» o «29 nov – 4 dic». */
function rango(desde: string, hasta: string): string {
  const a = partes(desde);
  const b = partes(hasta);
  if (a.m === b.m) return `${a.d}–${b.d} ${MESES_CORTO[b.m - 1]}`;
  return `${diaMes(desde)} – ${diaMes(hasta)}`;
}

/** «A, B y C». */
function lista(items: ReactNode[]): ReactNode {
  return items.map((it, i) => (
    <span key={i}>
      {i > 0 ? (i === items.length - 1 ? ' y ' : ', ') : null}
      {it}
    </span>
  ));
}

/** Número para wa.me: sólo dígitos; un número dominicano de 10 dígitos lleva el 1 delante. */
function numeroWhatsApp(telefono: string): string {
  const digitos = telefono.replace(/\D/g, '');
  if (digitos.length === 10 && /^(809|829|849)/.test(digitos)) return `1${digitos}`;
  return digitos;
}

function tonoMotivo(motivo: string): 'hoy' | 'urg' | 'rev' {
  if (motivo === 'Promesa vence hoy' || motivo === 'Cuota de hoy') return 'hoy';
  if (motivo === 'Promesa rota ayer') return 'rev';
  return 'urg';
}

// --- Acciones de la cola --------------------------------------------------------------

const ICONO_MOTIVO = {
  hoy: <CalendarClock aria-hidden="true" />,
  urg: <MapPin aria-hidden="true" />,
  rev: <Phone aria-hidden="true" />,
};

function AccionFila({ fila, can }: { fila: DashboardColaFila; can: Puede }) {
  const gestion = `/collections/contacts/new?loan=${fila.loan_id}`;
  let accion = fila.accion;
  if ((accion === 'llamar' || accion === 'whatsapp') && !fila.telefono) accion = 'visitar';

  if (accion === 'whatsapp') {
    return (
      <a
        href={`https://wa.me/${numeroWhatsApp(fila.telefono!)}`}
        target="_blank"
        rel="noopener noreferrer"
        className="cf-btn cf-btn--secondary cf-btn--sm"
      >
        <MessageCircle aria-hidden="true" />
        <span className="db-queue__lbl">WhatsApp</span>
      </a>
    );
  }
  if (accion === 'llamar') {
    return (
      <a href={`tel:${fila.telefono!.replace(/[^\d+]/g, '')}`} className="cf-btn cf-btn--secondary cf-btn--sm">
        <Phone aria-hidden="true" />
        <span className="db-queue__lbl">Llamar</span>
      </a>
    );
  }
  if (accion === 'registrar_pago') {
    if (!can('payments.create')) return null;
    return (
      <Link href={`/payments/new?loan=${fila.loan_id}`} className="cf-btn cf-btn--secondary cf-btn--sm">
        <Banknote aria-hidden="true" />
        <span className="db-queue__lbl">Registrar pago</span>
      </Link>
    );
  }
  if (!can('collections.contacts')) return null;
  return (
    <Link href={gestion} className="cf-btn cf-btn--secondary cf-btn--sm">
      {accion === 'reprogramar' ? <CalendarClock aria-hidden="true" /> : <MapPin aria-hidden="true" />}
      <span className="db-queue__lbl">{accion === 'reprogramar' ? 'Reprogramar' : 'Visitar'}</span>
    </Link>
  );
}

/** `monedaDefecto`: la de las filas que no traen la suya. */
function columnasCola(can: Puede, monedaDefecto: string): ColumnDef<DashboardColaFila, any>[] {
  return [
    {
      id: 'prioridad',
      header: '#',
      accessorKey: 'prioridad',
      meta: { type: 'num' },
      cell: ({ row }) => (
        <span className={`db-prio${/sin gestión/.test(row.original.motivo) ? '' : ' db-prio--hi'}`}>
          {row.original.prioridad}
        </span>
      ),
    },
    {
      id: 'cliente',
      header: 'Cliente',
      accessorKey: 'cliente',
      cell: ({ row }) => (
        <>
          <Link href={`/loans/${row.original.loan_id}`} className="font-medium hover:underline">
            {row.original.cliente}
          </Link>
          <span className="cf-table__sub cf-mono">{row.original.numero}</span>
          {/* En móvil la columna Motivo se oculta y el motivo va bajo el cliente. */}
          <span className="cf-table__sub db-queue__why">
            {row.original.motivo} · {row.original.detalle}
          </span>
        </>
      ),
    },
    {
      id: 'motivo',
      header: 'Motivo',
      accessorKey: 'motivo',
      cell: ({ row }) => {
        const tono = tonoMotivo(row.original.motivo);
        return (
          <>
            <span className={`db-why db-why--${tono}`}>
              {ICONO_MOTIVO[tono]}
              {row.original.motivo}
            </span>
            <span className="cf-table__sub">{row.original.detalle}</span>
          </>
        );
      },
    },
    {
      id: 'vencido',
      header: 'Vencido',
      accessorFn: (f) => aNumero(f.vencido),
      meta: { type: 'num' },
      cell: ({ row }) => <span className="cf-amount">{money(row.original.vencido, row.original.moneda ?? monedaDefecto, 2)}</span>,
    },
    {
      id: 'accion',
      header: () => <span className="sr-only">Acción</span>,
      meta: { sortable: false, type: 'num' },
      cell: ({ row }) => <AccionFila fila={row.original} can={can} />,
    },
  ];
}

// --- Página ---------------------------------------------------------------------------

/** `alternar`: enlace a Gerencia para quien puede ver los dos dashboards. */
export default function Cobranza({ alternar }: { alternar?: { label: string; href: string } }) {
  const { user } = useAuth();
  const can = useCan();
  const monedaDefecto = useConfig().config.currency;
  const [period, setPeriod] = useState<CollectionsPeriod>('today');
  // Moneda elegida por el usuario; sin elegir no se manda `?moneda` y el servidor abre en la que tenga datos
  // (la config puede no haber cargado aún y traer la moneda por defecto de reemplazo).
  const [elegida, setElegida] = useState<string | undefined>(undefined);

  const query = useQuery({
    queryKey: ['dashboard', 'collections', period, elegida],
    queryFn: () => dashboardAPI.getCollections(period, elegida),
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  const moneda = elegida ?? data?.moneda ?? monedaDefecto;

  const ahora = data?.generado ?? hoyLocal();
  const hora = Number(ahora.slice(11, 13));
  const horaDatos = ahora.slice(11, 16);

  const resumen = data ? (
    <>
      {saludo(hora)}
      {user?.first_name ? `, ${user.first_name}` : ''}.{' '}
      {data.alertas.promesas_hoy.cantidad === 0
        ? 'Hoy no vence ninguna promesa de pago.'
        : data.alertas.promesas_hoy.cantidad === 1
          ? 'Hoy vence 1 promesa de pago.'
          : `Hoy vencen ${data.alertas.promesas_hoy.cantidad.toLocaleString('es-DO')} promesas de pago.`}
      {data.alertas.sin_gestion.cantidad > 0
        ? data.alertas.sin_gestion.cantidad === 1
          ? ' 1 préstamo con más de 30 días de atraso lleva 7 días o más sin gestión.'
          : ` ${data.alertas.sin_gestion.cantidad.toLocaleString('es-DO')} préstamos con más de 30 días de atraso llevan 7 días o más sin gestión.`
        : null}{' '}
      {data.cola.total > 0 ? (
        <>
          <a href="#s03" className="db-link">
            La cola tiene {cuenta(data.cola.total, 'gestión', 'gestiones')}
          </a>
          .
        </>
      ) : (
        'La cola está vacía.'
      )}
    </>
  ) : undefined;

  return (
    <main className="cf-root cf-screen db-page min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <PageHeader
          eyebrow={encabezado(ahora, 'Cobranza')}
          title="Dashboard"
          subtitle={resumen}
          actions={
            <>
              <PeriodTabs
                label="Periodo de los indicadores"
                options={PERIODOS}
                value={period}
                onChange={(v) => setPeriod(v as CollectionsPeriod)}
              />
              <SelectorMoneda monedas={data?.monedas ?? []} value={moneda} onChange={setElegida} />
              <Alternar alternar={alternar} />
              {can('collections.contacts') ? (
                <Link href="/collections/contacts/new" className="cf-btn cf-btn--secondary">
                  Registrar gestión
                </Link>
              ) : null}
              {can('payments.create') ? (
                <Link href="/payments/new" className="cf-btn cf-btn--primary">
                  <Plus aria-hidden="true" />
                  Registrar pago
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
            <CarteraCobro data={data} horaDatos={horaDatos} />
            <Atencion data={data} hoy={ahora} can={can} />
            <QueHago data={data} can={can} />
            <Analisis data={data} hoy={ahora} />
          </div>
        )}
      </div>
    </main>
  );
}

// --- 01 Cartera de cobro --------------------------------------------------------------

function CarteraCobro({ data, horaDatos }: { data: CollectionsDashboard; horaDatos: string }) {
  const monedaDefecto = useConfig().config.currency;
  const moneda = data.moneda;
  // Con varias monedas, los indicadores de una moneda dicen cuál es.
  const enMoneda = data.monedas.length > 1 ? ` · ${simboloMoneda(moneda)}` : '';
  const gestion = data.prestamos_en_gestion;
  const vencido = data.vencido;
  const ef = data.eficiencia;
  const fin = data.eficiencia_financiera;
  const prom = data.promesas_cumplidas;

  let delta: KpiItem['delta'];
  if (ef && fin && ef.pct !== null && fin.pct !== null) {
    const dif = Math.round((aNumero(ef.pct) - aNumero(fin.pct)) * 10) / 10;
    delta =
      dif === 0
        ? { text: 'Igual que la financiera', tone: 'neutral' }
        : { text: `${dif > 0 ? '+' : '−'}${Math.abs(dif).toFixed(1)} pts vs la financiera (${pct(fin.pct)})`, tone: dif > 0 ? 'good' : 'bad' };
  }

  const kpis: KpiItem[] = [
    {
      label: 'Préstamos en gestión',
      value: gestion.prestamos.toLocaleString('es-DO'),
      hint: (
        <span>
          {prestamosYClientes(gestion.prestamos, gestion.clientes)} · {cuenta(vencido.prestamos_30, 'préstamo', 'préstamos')} con más de 30 días de atraso
        </span>
      ),
      how: (
        <Como formula={prestamosYClientes(gestion.prestamos, gestion.clientes)}>
          Préstamos con cuotas vencidas, con una promesa de pago abierta o con una cuota que vence en los próximos 3 días.
        </Como>
      ),
    },
    {
      label: 'Saldo vencido',
      value: formatMontos(vencido.monto, monedaDefecto, { decimales: 2 }),
      tone: Object.values(vencido.monto).some((v) => aNumero(v) > 0) ? 'overdue' : 'default',
      hint: (
        <span>
          en {cuenta(vencido.cuotas, 'cuota vencida', 'cuotas vencidas')} de {cuenta(vencido.prestamos, 'préstamo', 'préstamos')}
        </span>
      ),
      how: (
        <Como formula={`Σ ${cuenta(vencido.cuotas, 'cuota', 'cuotas')} = ${formatMontos(vencido.monto, monedaDefecto, { decimales: 2 })}`}>
          Lo pendiente de las cuotas vencidas y no pagadas (capital, interés y mora). No es el saldo completo del préstamo.
        </Como>
      ),
    },
    {
      label: 'Promesas cumplidas · 30 días',
      value: pct(prom.pct),
      hint:
        prom.vencidas === 0 ? (
          <span>Ninguna promesa venció en los últimos 30 días</span>
        ) : (
          <span>
            {prom.cumplidas.toLocaleString('es-DO')} de {cuenta(prom.vencidas, 'promesa vencida', 'promesas vencidas')} ·{' '}
            {cuenta(prom.rotas_ayer, 'rota ayer', 'rotas ayer')}
          </span>
        ),
      how: (
        <Como formula={prom.pct !== null ? `${prom.cumplidas} ÷ ${prom.vencidas} = ${pct(prom.pct)}` : undefined}>
          Promesas pagadas en su fecha ÷ promesas cuya fecha ya pasó, en los últimos 30 días hasta ayer. Un pago parcial cuenta como
          rota.
        </Como>
      ),
    },
  ];

  if (ef) {
    kpis.splice(2, 0, {
      label: `Eficiencia de cobro · ${palabraPeriodo(data.periodo)}${enMoneda}`,
      value: pct(ef.pct),
      delta,
      hint:
        ef.pct === null ? (
          <span>Sin cuotas exigibles en el periodo</span>
        ) : (
          <span>
            {money(ef.cobrado, moneda)} de {money(ef.exigible, moneda, 2)} exigible
          </span>
        ),
      how: (
        <Como formula={ef.pct !== null ? `${money(ef.cobrado, moneda, 2)} ÷ ${money(ef.exigible, moneda, 2)} = ${pct(ef.pct)}` : undefined}>
          Cobrado ÷ exigible del periodo. Exigible = lo que se debía al inicio del periodo de las cuotas vencidas y de las que vencen
          hasta hoy. Se compara con la eficiencia de toda la financiera.
        </Como>
      ),
    });
  }

  return (
    <Seccion
      id="s01"
      num="01"
      title="Cartera de cobro"
      question={`¿Cómo va la cobranza? · datos de hoy a las ${horaDatos}`}
      link={{ label: 'Mesa de cobranza', href: '/collections' }}
    >
      <KpiStrip items={kpis} className="db-kpis" />
    </Seccion>
  );
}

// --- 02 Requiere atención -------------------------------------------------------------

function conMontos(filas: DashboardAlertaFila[], cantidad: number, monedaDefecto: string): ReactNode {
  const items: ReactNode[] = filas.map((f) => (
    <>
      {f.cliente} <span className="db-mono">{money(f.vencido, f.moneda ?? monedaDefecto, 2)}</span>
    </>
  ));
  if (cantidad > filas.length) items.push(`${cantidad - filas.length} más`);
  return lista(items);
}

function itemsAtencion(data: CollectionsDashboard, hoy: string, can: Puede, monedaDefecto: string): AlertItem[] {
  const items: AlertItem[] = [];
  const { sin_gestion, escalados, promesas_hoy, rotas_ayer } = data.alertas;

  if (sin_gestion.cantidad > 0) {
    const nombres: ReactNode[] = sin_gestion.filas.map((f) => `${f.cliente} (${cuenta(f.dias_atraso, 'día', 'días')})`);
    if (sin_gestion.cantidad > sin_gestion.filas.length) nombres.push(`${sin_gestion.cantidad - sin_gestion.filas.length} más`);
    items.push({
      severity: 'urgente',
      title: `${cuenta(sin_gestion.cantidad, 'préstamo', 'préstamos')} +30 días sin gestión en 7 días · ${formatMontos(sin_gestion.vencido, monedaDefecto, { decimales: 2 })} vencido`,
      href: can('collections.view') ? '/loans/overdue' : undefined,
      text: <>{lista(nombres)}. Están en la cola de hoy.</>,
      actions: can('collections.view')
        ? [{ label: sin_gestion.cantidad === 1 ? 'Ver el préstamo' : `Ver los ${sin_gestion.cantidad}`, href: '/loans/overdue' }]
        : [],
    });
  }

  if (escalados.cantidad === 1 && escalados.filas[0]) {
    const f = escalados.filas[0];
    const vf = f.visita_fallida;
    const gestion = `/collections/contacts/new?loan=${f.loan_id}`;
    items.push({
      severity: 'urgente',
      title: `${f.cliente} · escalado${vf ? `, visita fallida ${cuando(vf.fecha, hoy)}` : ''}`,
      href: `/loans/${f.loan_id}`,
      text: (
        <>
          <span className="db-mono">{f.numero}</span> · {cuenta(f.dias_atraso, 'día', 'días')} de atraso ·{' '}
          <span className="db-mono">{money(f.vencido, f.moneda ?? monedaDefecto, 2)}</span> vencido · escalado {cuando(f.fecha, hoy) === 'hoy' || cuando(f.fecha, hoy) === 'ayer' ? cuando(f.fecha, hoy) : `el ${cuando(f.fecha, hoy)}`}
          {vf && RESULTADO_VISITA[vf.resultado] ? ` · en la visita: ${RESULTADO_VISITA[vf.resultado]}` : ''}.
        </>
      ),
      actions: [
        ...(can('collections.contacts') ? [{ label: vf ? 'Reprogramar visita' : 'Registrar gestión', href: gestion }] : []),
        { label: 'Expediente', href: `/loans/${f.loan_id}` },
      ],
    });
  } else if (escalados.cantidad > 0) {
    const nombres: ReactNode[] = escalados.filas.map((f) => f.cliente);
    if (escalados.cantidad > escalados.filas.length) nombres.push(`${escalados.cantidad - escalados.filas.length} más`);
    items.push({
      severity: 'urgente',
      title: `${cuenta(escalados.cantidad, 'préstamo escalado', 'préstamos escalados')} sin resolver · ${formatMontos(escalados.vencido, monedaDefecto, { decimales: 2 })} vencido`,
      href: '/collections/contacts',
      text: escalados.filas.length > 0 ? <>{lista(nombres)}.</> : escalados.cantidad === 1 ? 'Revísalo en Gestiones.' : 'Revísalos en Gestiones.',
      actions: [{ label: 'Gestiones', href: '/collections/contacts' }],
    });
  }

  if (promesas_hoy.cantidad > 0) {
    items.push({
      severity: 'hoy',
      title: `${
        promesas_hoy.cantidad === 1 ? '1 promesa de pago vence hoy' : `${promesas_hoy.cantidad} promesas de pago vencen hoy`
      } · ${formatMontos(promesas_hoy.vencido, monedaDefecto, { decimales: 2 })} vencido`,
      href: '/collections',
      text: <>Vencido de cada préstamo: {conMontos(promesas_hoy.filas, promesas_hoy.cantidad, monedaDefecto)}.</>,
      actions: [{ label: 'Ver promesas', href: '/collections' }],
    });
  }

  if (rotas_ayer.cantidad > 0) {
    items.push({
      severity: 'seguimiento',
      title: rotas_ayer.cantidad === 1 ? '1 promesa rota ayer' : `${rotas_ayer.cantidad} promesas rotas ayer`,
      href: '/collections/contacts',
      text: <>{conMontos(rotas_ayer.filas, rotas_ayer.cantidad, monedaDefecto)}. Llama hoy y registra una nueva fecha o escala.</>,
      actions: [{ label: 'Gestiones', href: '/collections/contacts' }],
    });
  }
  return items;
}

function Atencion({ data, hoy, can }: { data: CollectionsDashboard; hoy: string; can: Puede }) {
  const monedaDefecto = useConfig().config.currency;
  const items = itemsAtencion(data, hoy, can, monedaDefecto);
  return (
    <Seccion
      id="s02"
      num="02"
      title="Requiere atención"
      question="¿Qué no puede esperar a mañana?"
      link={can('collections.view') ? { label: 'Préstamos en mora', href: '/loans/overdue' } : undefined}
    >
      {items.length > 0 ? <AlertList items={items} /> : <p className="db-nada">Nada urgente ahora.</p>}
    </Seccion>
  );
}

// --- 03 Qué hago ahora ----------------------------------------------------------------

function QueHago({ data, can }: { data: CollectionsDashboard; can: Puede }) {
  const monedaDefecto = useConfig().config.currency;
  const columnas = useMemo(() => columnasCola(can, monedaDefecto), [can, monedaDefecto]);
  const cola = data.cola;
  return (
    <Seccion
      id="s03"
      num="03"
      title="Qué hago ahora"
      question="La cola de hoy, en orden: primero lo que vence hoy, luego lo que lleva más tiempo sin gestión"
      link={{ label: 'Todas las gestiones', href: '/collections/contacts' }}
    >
      <div className={data.cuotas_hoy ? 'db-work' : 'db-work db-work--solo'}>
        <section aria-labelledby="w-queue">
          <div className="db-panel__h db-panel__h--open">
            <h3 className="db-panel__t" id="w-queue">
              Cola de gestiones
            </h3>
            <span className="db-panel__s">
              {cuenta(cola.total, 'pendiente', 'pendientes')} · <span className="db-mono db-strong">{formatMontos(cola.en_juego, monedaDefecto, { decimales: 2 })}</span> en juego
            </span>
          </div>
          {cola.filas.length > 0 ? (
            <>
              <div className="db-queue db-mini">
                <DataTable columns={columnas} data={cola.filas} labelledBy="w-queue" initialSort={{ id: 'prioridad', desc: false }} />
              </div>
              <p className="db-note">
                {cola.total > cola.filas.length ? `Se muestran las primeras ${cola.filas.length} de ${cola.total}. ` : ''}
                Al registrar la gestión, la fila sale de la cola y la próxima sube. Primero van las promesas que vencen hoy, las
                visitas fallidas de hoy, las promesas rotas ayer y las cuotas de hoy; luego, días sin gestión × saldo vencido.
              </p>
            </>
          ) : (
            <p className="db-nada">No hay gestiones pendientes</p>
          )}
        </section>
        {data.cuotas_hoy ? (
          <div className="db-work__side">
            <CuotasHoy cuotas={data.cuotas_hoy} id="w-due" titulo="Cuotas de hoy" medidor="Cobrado" apilado moneda={data.moneda} />
          </div>
        ) : null}
      </div>
    </Seccion>
  );
}

// --- 04 Análisis ----------------------------------------------------------------------

function Analisis({ data, hoy }: { data: CollectionsDashboard; hoy: string }) {
  const moneda = data.moneda;
  const tramos = data.mora_por_tramo;
  const cuotasMora = tramos.reduce((s, t) => s + t.cuotas, 0);
  const montoMora = tramos.reduce((s, t) => s + aNumero(t.monto), 0);
  const primero = tramos.find((t) => t.tramo === '1_30');

  const ges = data.gestiones_semana;
  const dias = ges.dias;
  const rangoSemana = dias.length ? rango(dias[0].dia, dias[dias.length - 1].dia) : '';
  const semanaAbierta = dias.length > 0 && dias[dias.length - 1].dia >= hoy.slice(0, 10);

  const prom = data.promesas_por_semana;
  const hastaDe = useMemo(() => new Map(prom.semanas.map((s) => [s.desde, s.hasta])), [prom.semanas]);
  const conteo = (v: number) => v.toLocaleString('es-DO');

  return (
    <Seccion
      id="s04"
      num="04"
      title="Análisis"
      question="¿La gestión está moviendo la mora?"
      link={{ label: 'Reportes de cobranza', href: '/collections/reports' }}
    >
      <div className="db-an3">
        <section aria-labelledby="c-tramo">
          <div className="db-panel__h">
            <h3 className="db-panel__t" id="c-tramo">
              Mora por tramo{data.monedas.length > 1 ? ` · ${simboloMoneda(moneda)}` : ''}
            </h3>
            <span className="db-panel__s">
              {cuenta(cuotasMora, 'cuota', 'cuotas')} · {money(montoMora, moneda, 2)}
            </span>
          </div>
          <HBars
            ariaLabel="Saldo vencido por días de atraso de cada cuota"
            rows={tramos.map((t) => ({
              label: (
                <>
                  {TRAMOS[t.tramo]}
                  <small>días</small>
                </>
              ),
              value: money(t.monto, moneda),
              sub: (
                <>
                  {cuenta(t.cuotas, 'cuota', 'cuotas')} · {pct(t.pct)}
                </>
              ),
              pct: t.pct,
            }))}
          />
          {primero && primero.pct !== null && montoMora > 0 ? (
            <p className="db-note">
              El tramo 1–30 es el {pct(primero.pct)} del vencido: es donde una llamada a tiempo evita que pase a más de 30 días.
            </p>
          ) : null}
        </section>

        <section aria-labelledby="c-ges">
          <div className="db-panel__h">
            <h3 className="db-panel__t" id="c-ges">
              Gestiones de la semana
            </h3>
            <span className="db-panel__s">{rangoSemana}</span>
          </div>
          <BarChart
            series={[
              { key: 'gestiones', label: 'Gestiones', tone: 'sage' },
              { key: 'contactados', label: 'Contactados', tone: 'forest' },
            ]}
            data={dias as unknown as Record<string, string | number | boolean | null>[]}
            xKey="dia"
            xHeader="Día"
            xFormat={(d) => `${diaSemana(d).slice(0, 3).toLowerCase()} ${partes(d).d}`}
            xTitle={(d) => `${diaSemana(d).toLowerCase()} ${diaMes(d)}`}
            format={conteo}
            ariaLabel={`Gestiones y contactados por día, ${rangoSemana}: ${cuenta(ges.gestiones, 'gestión', 'gestiones')}, ${cuenta(
              ges.contactados,
              'contactado',
              'contactados',
            )} (${pct(ges.tasa_contacto)}).`}
          />
          {ges.gestiones > 0 ? (
            <p className="db-note">
              Tasa de contacto <span className="db-mono db-strong">{pct(ges.tasa_contacto)}</span>: {conteo(ges.contactados)} contactados de{' '}
              {cuenta(ges.gestiones, 'gestión', 'gestiones')}.{semanaAbierta ? ' La semana aún no cierra.' : ''}
            </p>
          ) : null}
        </section>

        <section aria-labelledby="c-prom">
          <div className="db-panel__h">
            <h3 className="db-panel__t" id="c-prom">
              Promesas por semana
            </h3>
            <span className="db-panel__s">últimas 4 semanas</span>
          </div>
          <BarChart
            series={[
              { key: 'vencidas', label: 'Vencidas', tone: 'sage' },
              { key: 'cumplidas', label: 'Cumplidas', tone: 'forest' },
            ]}
            data={prom.semanas as unknown as Record<string, string | number | boolean | null>[]}
            xKey="desde"
            xHeader="Semana"
            xFormat={diaMes}
            xTitle={(d) => rango(d, hastaDe.get(d) ?? d)}
            format={conteo}
            ariaLabel={`Promesas vencidas y cumplidas por semana en las últimas 4 semanas: ${cuenta(
              prom.vencidas,
              'promesa vencida',
              'promesas vencidas',
            )}, ${conteo(prom.cumplidas)} cumplidas (${pct(prom.cumplimiento)}).`}
          />
          {prom.vencidas > 0 ? (
            <p className="db-note">
              Cumplimiento <span className="db-mono db-strong">{pct(prom.cumplimiento)}</span>: {conteo(prom.cumplidas)} de{' '}
              {cuenta(prom.vencidas, 'promesa vencida', 'promesas vencidas')} se pagaron en su fecha.
            </p>
          ) : null}
        </section>
      </div>
    </Seccion>
  );
}
