import { Fragment, useState } from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { MBar, MKpi, MKpis, MRow, MSection } from '@/components/mobile';
import { aNumero } from '@/components/cf/charts/numbers';
import { SelectorMoneda } from '@/components/cf/SelectorMoneda';
import { ErrorState } from '@/components/ui/error-state';
import { getApiErrorMessage } from '@/lib/api/client';
import { dashboardAPI } from '@/lib/api/loans';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useConfig } from '@/lib/contexts/ConfigContext';
import { montoCorto } from '@/lib/format/montoCorto';
import { simboloMoneda } from '@/lib/utils/currency';
import { formatMontos, ordenarMontos, type Montos } from '@/lib/utils/montos';
import { amount, money } from '../customers/format';
import { cuenta, diaSemana, hoyLocal, MESES_CORTO, partes, saludo } from './comun';

/** «MIÉRCOLES 10 · ABR · 2026». */
function ceja(ahora: string): string {
  const { d, m, y } = partes(ahora);
  return `${diaSemana(ahora)} ${d} · ${MESES_CORTO[m - 1]} · ${y}`.toUpperCase();
}

const Cur = ({ moneda }: { moneda: string }) => <span className="m-kpi__c">{simboloMoneda(moneda)}</span>;

/** Total abreviado de un KPI: una moneda por segmento («RD$ 12.45M · US$ 3K»); sin datos, «0» en la por defecto. */
function KMontos({ montos, defecto }: { montos: Montos; defecto: string }) {
  const filas = Object.entries(ordenarMontos(montos, defecto)).filter(([, v]) => aNumero(v) !== 0);
  if (!filas.length) return <><Cur moneda={defecto} />0</>;
  return (
    <>
      {filas.map(([code, v], i) => (
        <Fragment key={code}>
          {i > 0 ? ' · ' : null}
          <Cur moneda={code} />
          {montoCorto(v)}
        </Fragment>
      ))}
    </>
  );
}

/** Inicio en teléfono: lo mismo que Gerencia, recortado por los bloques que mande el servidor. */
export default function InicioMovil() {
  const { user } = useAuth();
  const monedaDefecto = useConfig().config.currency;
  // Sin elegir no se manda `?moneda`: el servidor abre en la que tenga datos (la config puede no haber cargado).
  const [elegida, setElegida] = useState<string | undefined>(undefined);
  const query = useQuery({
    queryKey: ['dashboard', 'manager', 'month', elegida],
    queryFn: () => dashboardAPI.getManager('month', elegida),
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  // Los montos de una moneda (cobrado, vencido, cuotas de hoy) van en la que trae la respuesta.
  const enMoneda = data?.moneda ?? monedaDefecto;

  const ahora = data?.generado ?? hoyLocal();
  const hora = Number(ahora.slice(11, 13));
  const mes = MESES_CORTO[partes(ahora).m - 1];
  const nombre = user?.first_name;

  const hoy = data?.cuotas_hoy;
  const sol = data?.solicitudes;
  const lead: React.ReactNode[] = [];
  if (hoy) lead.push(<span key="c"><b>{hoy.cuotas - hoy.cobradas}</b> {hoy.cuotas - hoy.cobradas === 1 ? 'cuota por cobrar hoy' : 'cuotas por cobrar hoy'}</span>);
  if (sol) lead.push(<span key="s"><b>{sol.cantidad}</b> {sol.cantidad === 1 ? 'préstamo esperando aprobación' : 'préstamos esperando aprobación'}</span>);

  const total = hoy ? aNumero(hoy.total) : 0;
  const pctHoy = hoy && total > 0 ? Math.round((aNumero(hoy.cobrado) / total) * 100) : 0;

  const atencion = data
    ? [
        sol && sol.cantidad > 0 && {
          k: 'sol', n: sol.cantidad, titulo: 'Solicitudes por aprobar', detalle: formatMontos(sol.monto, monedaDefecto, { decimales: 2 }),
          href: '/loans?status=pending',
        },
        data.mora_sin_gestion && data.mora_sin_gestion.cantidad > 0 && {
          k: 'mora', n: data.mora_sin_gestion.cantidad, titulo: 'En mora +30 días', detalle: 'sin gestión en 7 días', href: '/collections',
        },
        data.promesas && data.promesas.hoy > 0 && {
          k: 'prom', n: data.promesas.hoy, titulo: 'Promesas de pago hoy', detalle: undefined, href: '/collections',
        },
      ].filter(Boolean) as { k: string; n: number; titulo: string; detalle?: string; href: string }[]
    : [];
  // La columna de la hora sólo se reserva si alguna fila ya tiene hora de cobro.
  const hayHora = !!data?.cuotas_hoy?.filas.some((f) => f.cobrada_a);
  const hayBloqueAtencion = !!data && (!!sol || !!data.mora_sin_gestion || !!data.promesas);

  return (
    <main className="cf-root cf-screen px-4 pb-8 pt-4">
      <div className="m-eyebrow">{ceja(ahora)}</div>
      <h1 className="m-inicio__h1">{nombre ? `${saludo(hora)}, ${nombre}` : saludo(hora)}</h1>
      <div className="mt-3">
        <SelectorMoneda monedas={data?.monedas ?? []} value={elegida ?? enMoneda} onChange={setElegida} />
      </div>
      {lead.length > 0 && (
        <p className="m-inicio__lead">
          {lead[0]}{lead.length > 1 && <> y </>}{lead[1]}.
        </p>
      )}

      {query.isError && !data && (
        <div className="mt-6">
          <ErrorState
            variant="page"
            title="No se pudo cargar el inicio"
            message={getApiErrorMessage(query.error, 'Revisa tu conexión e inténtalo de nuevo.')}
            onRetry={async () => {
              await query.refetch();
            }}
          />
        </div>
      )}
      {query.isLoading && <p role="status" className="m-vacio">Cargando indicadores…</p>}

      {data && (
        <>
          <MKpis>
            {data.cartera && (
              <MKpi etiqueta="Cartera activa" valor={<KMontos montos={data.cartera.bruta} defecto={monedaDefecto} />} nota={cuenta(data.cartera.prestamos, 'préstamo', 'préstamos')} />
            )}
            {data.eficiencia && (
              <MKpi
                etiqueta={`Cobrado · ${mes}`}
                valor={<><Cur moneda={enMoneda} />{montoCorto(data.eficiencia.cobrado)}</>}
                nota={data.eficiencia.pct != null ? `${aNumero(data.eficiencia.pct).toFixed(1)} % de lo exigible` : undefined}
              />
            )}
            {data.par?.['30'] && (
              <MKpi etiqueta="Vencido +30" tono="alerta" valor={<><Cur moneda={enMoneda} />{montoCorto(data.par['30'].saldo)}</>} nota={cuenta(data.par['30'].prestamos, 'préstamo', 'préstamos')} />
            )}
            {data.clientes && (
              <MKpi etiqueta="Clientes activos" valor={data.clientes.activos.toLocaleString('es-DO')} nota={`+${data.clientes.nuevos_mes} este mes`} />
            )}
          </MKpis>

          {hoy && (
            <MSection titulo="Por cobrar hoy" accion={{ label: 'Mesa →', href: '/collections' }}>
              <div className="m-avance">
                <span><b>{money(aNumero(hoy.cobrado), enMoneda, 2)}</b> de {amount(total, 2)}</span>
                <span>{pctHoy}%</span>
              </div>
              <MBar pct={pctHoy} />
              {hoy.filas.length === 0 ? (
                <p className="m-vacio">No vence ninguna cuota hoy</p>
              ) : (
                hoy.filas.map((f) => (
                  <MRow
                    key={f.loan_id}
                    href={`/loans/${f.loan_id}`}
                    inicio={hayHora ? <span className="m-hora">{f.cobrada_a ? f.cobrada_a.slice(0, 5) : ''}</span> : undefined}
                    titulo={<span style={f.cobrada_a ? { textDecoration: 'line-through' } : undefined}>{f.cliente}</span>}
                    detalle={f.numero}
                    fin={amount(aNumero(f.monto), 2)}
                  />
                ))
              )}
            </MSection>
          )}

          {hayBloqueAtencion && (
            <MSection titulo="Requiere atención">
              {atencion.length === 0 ? (
                <p className="m-vacio">Nada pendiente</p>
              ) : (
                atencion.map((a) => (
                  <MRow
                    key={a.k}
                    href={a.href}
                    inicio={<span className="m-num">{a.n}</span>}
                    titulo={a.titulo}
                    detalle={a.detalle}
                    fin={<ChevronRight className="m-chev" size={18} aria-hidden="true" />}
                  />
                ))
              )}
            </MSection>
          )}
        </>
      )}
    </main>
  );
}
