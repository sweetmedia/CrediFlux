import { useEffect, useState } from 'react';
import axios from 'axios';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import Link from '@/lib/navigation/link';
import { useAvisoSalida } from '@/lib/navigation';
import { billingAPI } from '@/lib/api/billing';
import { getApiErrorMessage } from '@/lib/api/client';
import { useCan } from '@/lib/permissions';
import { PageHeader } from '@/components/cf/PageHeader';
import { ErrorState } from '@/components/ui/error-state';
import { Field } from '@/components/ui/field';
import { useConfirm } from '@/components/ui/confirm-dialog';
import type {
  DGIIEnvironment,
  ECFProviderConfig,
  ECFModoEmision,
  ECFProviderConfigUpdate,
  ECFProviderKey,
  ECFProviderStatus,
} from '@/types/billing';

type Ofrecido = 'nexconnect' | 'direct' | 'none';

const PROVEEDORES: { valor: Ofrecido; nombre: string; texto: string; recomendado?: boolean }[] = [
  {
    valor: 'nexconnect',
    nombre: 'NexConnect',
    recomendado: true,
    texto: 'NexConnect asigna el e-NCF, firma y envía a la DGII. No necesitas certificado ni secuencias propias.',
  },
  {
    valor: 'direct',
    nombre: 'DGII directo',
    texto: 'Necesitas un certificado digital y secuencias e-NCF propias, en Facturación › Certificados y Secuencias.',
  },
  { valor: 'none', nombre: 'Sin facturación', texto: 'No se emiten e-CF desde CrediFlux.' },
];

const AMBIENTES: { valor: DGIIEnvironment; etiqueta: string; nombre: string }[] = [
  { valor: 'testecf', etiqueta: 'Pruebas · testecf', nombre: 'Pruebas' },
  { valor: 'certecf', etiqueta: 'Certificación · certecf', nombre: 'Certificación' },
  { valor: 'ecf', etiqueta: 'Producción · ecf', nombre: 'Producción' },
];

/** Proveedores que ya no se ofrecen pero una financiera puede tener guardados. */
const ANTIGUOS: Partial<Record<ECFProviderKey, string>> = { dgmax: 'DGMax.do', ef2: 'EF2' };

const MODOS_EMISION: { valor: ECFModoEmision; etiqueta: string }[] = [
  { valor: 'inmediato', etiqueta: 'Al momento' },
  { valor: 'cierre_dia', etiqueta: 'Al cierre del día' },
];

/** Errores de campo que la pantalla muestra junto a su control (el resto va a la alerta general). */
const CAMPOS_PROPIOS = ['api_key', 'ecf_provider', 'dgii_environment', 'ecf_auto_emision', 'ecf_modo_emision', 'ecf_hora_cierre'];

/** `23:00:00` → `23:00` (lo que entiende `<input type="time">`). */
const hhmm = (hora: string) => hora.slice(0, 5);

const PREFIJO_KEY = /^nxc_(test|live)_/;

const esOfrecido = (k: ECFProviderKey): k is Ofrecido => k === 'nexconnect' || k === 'direct' || k === 'none';

/** Errores de campo de un 400 del backend: `{ api_key: ['…'] }`. */
function erroresDeCampo(err: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!axios.isAxiosError(err) || err.response?.status !== 400) return out;
  const data = err.response.data as Record<string, unknown> | null;
  if (!data || typeof data !== 'object') return out;
  for (const [k, v] of Object.entries(data)) {
    const msg = Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(' ') : typeof v === 'string' ? v : '';
    if (msg) out[k] = msg;
  }
  return out;
}

function horaDe(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const hora = d.toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit', hour12: false });
  const hoy = new Date();
  const mismoDia = d.toDateString() === hoy.toDateString();
  return mismoDia ? `hoy ${hora}` : `${d.toLocaleDateString('es-DO', { day: '2-digit', month: '2-digit' })} ${hora}`;
}

function fechaDe(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('es-DO', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function FilaDato({ etiqueta, valor, mono, ultima }: { etiqueta: string; valor: string; mono?: boolean; ultima?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 py-2.5 text-[13px]${ultima ? '' : ' border-b border-forest-900/[0.06]'}`}>
      <span className="text-sage-600">{etiqueta}</span>
      <span className={`text-right text-forest-900${mono ? ' cf-mono' : ''}`}>{valor}</span>
    </div>
  );
}

function ResultadoPrueba({ r }: { r: ECFProviderStatus }) {
  const conectado = r.status === 'online';
  const titulo = conectado ? 'Conectado' : r.status === 'not_configured' ? 'No configurado' : 'Sin conexión';
  const detalle =
    r.status === 'not_configured'
      ? r.error || 'Falta configurar el proveedor.'
      : r.status === 'offline'
        ? 'No se pudo contactar al proveedor. Intenta de nuevo en unos minutos.'
        : r.status === 'error'
          ? r.http_code === 401 || r.http_code === 403
            ? 'El proveedor rechazó la API key. Revisa que sea correcta y esté activa.'
            : r.error || 'El proveedor respondió con un error.'
          : null;
  const ambiente = AMBIENTES.find((a) => a.valor === r.environment)?.nombre ?? r.environment;
  const filas: [string, string, boolean][] = [];
  if (ambiente) filas.push(['Ambiente', ambiente, false]);
  if (r.latency_ms != null) filas.push(['Respuesta', `${r.latency_ms} ms`, true]);
  if (r.checked_at) filas.push(['Probado', horaDe(r.checked_at), true]);
  if (conectado) filas.push(['Último e-CF', r.ultimo_ecf?.encf ?? 'Ninguno todavía', !!r.ultimo_ecf]);
  return (
    <div role="status" className="mt-1">
      <div className="flex items-center gap-2 text-[14px] font-medium text-forest-900">
        <span className={`set-dot set-dot--${conectado ? 'ok' : 'warn'}`} aria-hidden="true" />
        {titulo}
      </div>
      {detalle ? <p className="mt-2 text-[12px] leading-relaxed text-sage-600">{detalle}</p> : null}
      {filas.length > 0 ? (
        <div className="mt-4 border-t border-forest-900/[0.06]">
          {filas.map(([e, v, m], i) => (
            <FilaDato key={e} etiqueta={e} valor={v} mono={m} ultima={i === filas.length - 1} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default function ECFSettingsPage() {
  const can = useCan();
  const puedeVer = can('billing.view');
  const puedeEditar = can('billing.config');
  const [confirmar, dialogo] = useConfirm();

  const [config, setConfig] = useState<ECFProviderConfig | null>(null);
  const [errorCarga, setErrorCarga] = useState('');
  const [cargando, setCargando] = useState(true);

  const [proveedor, setProveedor] = useState<Ofrecido | null>(null);
  const [ambiente, setAmbiente] = useState<DGIIEnvironment>('testecf');
  const [reemplazando, setReemplazando] = useState(false);
  const [autoActiva, setAutoActiva] = useState(false);
  const [modoEmision, setModoEmision] = useState<ECFModoEmision>('inmediato');
  const [horaCierre, setHoraCierre] = useState('23:00');
  const [apiKey, setApiKey] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [errorGeneral, setErrorGeneral] = useState('');
  const [guardando, setGuardando] = useState(false);

  const [probando, setProbando] = useState(false);
  const [resultado, setResultado] = useState<ECFProviderStatus | null>(null);

  const aplicar = (c: ECFProviderConfig) => {
    setConfig(c);
    setProveedor(esOfrecido(c.ecf_provider) ? c.ecf_provider : null);
    setAmbiente(c.dgii_environment);
    setAutoActiva(c.ecf_auto_emision);
    setModoEmision(c.ecf_modo_emision);
    setHoraCierre(hhmm(c.ecf_hora_cierre));
    setApiKey('');
    setReemplazando(false);
  };

  const cargar = async () => {
    try {
      setCargando(true);
      setErrorCarga('');
      aplicar(await billingAPI.getProviderConfig());
    } catch (err) {
      setErrorCarga(getApiErrorMessage(err, 'No pudimos cargar la configuración de facturación electrónica'));
    } finally {
      setCargando(false);
    }
  };

  useEffect(() => {
    if (puedeVer) void cargar();
    else setCargando(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [puedeVer]);

  // La key sólo se ve (y sólo cuenta y se manda) con NexConnect elegido.
  const llave = proveedor === 'nexconnect' ? apiKey.trim() : '';
  const autoSucia =
    !!config &&
    (autoActiva !== config.ecf_auto_emision ||
      modoEmision !== config.ecf_modo_emision ||
      (modoEmision === 'cierre_dia' && horaCierre !== hhmm(config.ecf_hora_cierre)));
  const sucio =
    !!config &&
    ((proveedor !== null && proveedor !== config.ecf_provider) || ambiente !== config.dgii_environment || !!llave || autoSucia);

  useAvisoSalida(sucio && puedeEditar, () =>
    confirmar({
      title: 'Tienes cambios sin guardar. ¿Salir sin guardar?',
      confirmLabel: 'Salir sin guardar',
      cancelLabel: 'Seguir editando',
      variant: 'destructive',
    }),
  );

  const guardar = async (update: ECFProviderConfigUpdate, mensaje: string) => {
    try {
      setGuardando(true);
      setErrores({});
      setErrorGeneral('');
      aplicar(await billingAPI.updateProviderConfig(update));
      setResultado(null);
      toast.success(mensaje);
    } catch (err) {
      const porCampo = erroresDeCampo(err);
      const propios = CAMPOS_PROPIOS.filter((k) => porCampo[k]);
      if (propios.length) setErrores(porCampo);
      else setErrorGeneral(getApiErrorMessage(err, 'No se pudo guardar la configuración'));
    } finally {
      setGuardando(false);
    }
  };

  const onGuardar = async () => {
    if (!config || proveedor === null) return;
    setErrores({});
    if (proveedor === 'nexconnect' && llave && !PREFIJO_KEY.test(llave)) {
      setErrores({ api_key: 'La API key de NexConnect empieza por nxc_test_ o nxc_live_.' });
      return;
    }
    const update: ECFProviderConfigUpdate = {};
    if (proveedor !== config.ecf_provider) update.ecf_provider = proveedor;
    if (ambiente !== config.dgii_environment) update.dgii_environment = ambiente;
    if (llave) update.api_key = llave;
    if (autoSucia) {
      update.ecf_auto_emision = autoActiva;
      update.ecf_modo_emision = modoEmision;
      update.ecf_hora_cierre = horaCierre || hhmm(config.ecf_hora_cierre);
    }

    if (update.ecf_provider) {
      const nombre = PROVEEDORES.find((p) => p.valor === proveedor)?.nombre ?? proveedor;
      const ok = await confirmar({
        title: '¿Cambiar el proveedor de facturación electrónica?',
        description: `Los comprobantes nuevos se emitirán con ${nombre}. Los que ya se emitieron siguen en el flujo con el que salieron.`,
        confirmLabel: 'Cambiar proveedor',
      });
      if (!ok) return;
    }
    await guardar(update, 'Configuración de facturación electrónica guardada');
  };

  const quitarKey = async () => {
    const ok = await confirmar({
      title: '¿Quitar la API key de NexConnect?',
      description: 'Sin key, CrediFlux no podrá emitir ni consultar e-CF en NexConnect hasta que guardes una nueva.',
      confirmLabel: 'Quitar API key',
      variant: 'destructive',
    });
    if (!ok) return;
    await guardar({ clear_api_key: true }, 'API key eliminada');
  };

  const probar = async () => {
    try {
      setProbando(true);
      setResultado(await billingAPI.testProviderConnection());
    } catch (err) {
      setResultado({ status: 'error', error: getApiErrorMessage(err, 'No se pudo probar la conexión') });
    } finally {
      setProbando(false);
    }
  };

  const volver = (
    <Link href="/settings" className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-sage-600 hover:text-forest-900">
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
      Configuración
    </Link>
  );
  const encabezado = (acciones?: React.ReactNode) => (
    <PageHeader
      eyebrow={<>Configuración &nbsp;—&nbsp; comprobantes fiscales electrónicos</>}
      title="Facturación electrónica"
      subtitle="Elige cómo se emiten tus comprobantes electrónicos ante la DGII."
      actions={acciones}
    />
  );
  const marco = (hijos: React.ReactNode, ocupado?: boolean) => (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8" aria-busy={ocupado || undefined}>
      <div className="mx-auto max-w-[1400px]">{hijos}</div>
      {dialogo}
    </main>
  );

  if (!puedeVer) {
    return marco(
      <>
        {volver}
        {encabezado()}
        <p className="text-[13px] text-sage-600">No tienes permiso para ver la facturación electrónica.</p>
      </>,
    );
  }
  if (cargando) return marco(<p className="py-16 text-center text-[13px] text-sage-600">Cargando…</p>, true);
  if (!config) {
    return marco(
      <>
        {volver}
        {encabezado()}
        <ErrorState message={errorCarga} onRetry={() => void cargar()} />
      </>,
    );
  }

  const antiguo = ANTIGUOS[config.ecf_provider];
  const bloqueado = !puedeEditar || guardando;
  const esNexConnect = proveedor === 'nexconnect';
  // Numeración de las secciones visibles, sin saltos cuando alguna se oculta.
  const secciones = ['prov', ...(proveedor && proveedor !== 'none' ? ['amb'] : []), ...(esNexConnect ? ['key'] : []), 'auto'];
  const numSeccion = (clave: string) => String(secciones.indexOf(clave) + 1).padStart(2, '0');
  const hayKey = config.has_api_key;
  const mostrarInput = esNexConnect && (!hayKey || reemplazando);
  const keyDePrueba = llave ? llave.startsWith('nxc_test_') : hayKey && !reemplazando ? config.is_test_key === true : false;
  const avisoPrueba = esNexConnect && ambiente === 'ecf' && keyDePrueba;
  const hayProbar = esOfrecido(config.ecf_provider) && config.ecf_provider !== 'none';

  const acciones = puedeEditar ? (
    <button type="button" className="cf-btn cf-btn--primary" disabled={!sucio || proveedor === null || guardando} onClick={() => void onGuardar()}>
      {guardando ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
      Guardar
    </button>
  ) : undefined;

  return marco(
    <>
      {volver}
      {encabezado(acciones)}

      {errorGeneral ? (
        <div role="alert" className="cf-alert-flame mb-6">
          <div className="min-w-0 break-words">
            <strong className="font-display font-semibold">No se guardaron los cambios.</strong> {errorGeneral}
          </div>
        </div>
      ) : null}
      {errores.ecf_provider || errores.dgii_environment ? (
        <div role="alert" className="cf-alert-flame mb-6">
          <div className="min-w-0 break-words">{[errores.ecf_provider, errores.dgii_environment].filter(Boolean).join(' ')}</div>
        </div>
      ) : null}

      <div className="grid grid-cols-12 gap-y-8 lg:gap-x-10">
        <div className="col-span-12 min-w-0 lg:col-span-8">
          <section className="cf-sec" style={{ paddingTop: 0 }} aria-labelledby="ecf-prov-t">
            <div className="cf-sec__head">
              <div className="cf-sec__eyebrow">{numSeccion('prov')}</div>
              <h2 id="ecf-prov-t" className="cf-sec__title">Proveedor</h2>
            </div>
            {antiguo ? (
              <p role="status" className="mb-3 text-[13px] text-flame-700">
                Proveedor actual: {antiguo} (ya no se ofrece). Elige uno de estos.
              </p>
            ) : null}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" role="radiogroup" aria-label="Proveedor e-CF">
              {PROVEEDORES.map((p) => (
                <label key={p.valor} className={`cf-card prov flex cursor-pointer flex-col gap-2${proveedor === p.valor ? ' on' : ''}`}>
                  <input
                    type="radio"
                    name="ecf_provider"
                    className="sr-only"
                    aria-label={p.nombre}
                    checked={proveedor === p.valor}
                    disabled={bloqueado}
                    onChange={() => setProveedor(p.valor)}
                  />
                  <span className="flex items-center justify-between gap-2 font-display text-[15px] font-bold text-forest-900">
                    {p.nombre}
                    {p.recomendado ? <span className="cf-badge cf-badge--activo">Recomendado</span> : null}
                  </span>
                  <span className="text-[12px] leading-relaxed text-sage-600">{p.texto}</span>
                  {p.valor === 'direct' && proveedor === 'direct' ? (
                    <span className="flex gap-3 text-[12px]">
                      <Link href="/billing/certificates" className="font-medium text-forest-900 underline">Certificados</Link>
                      <Link href="/billing/sequences" className="font-medium text-forest-900 underline">Secuencias</Link>
                    </span>
                  ) : null}
                </label>
              ))}
            </div>
          </section>

          {proveedor && proveedor !== 'none' ? (
            <section className="cf-sec" style={esNexConnect ? undefined : { borderBottom: 0 }} aria-labelledby="ecf-amb-t">
              <div className="cf-sec__head">
                <div className="cf-sec__eyebrow">{numSeccion('amb')}</div>
                <h2 id="ecf-amb-t" className="cf-sec__title">Ambiente DGII</h2>
              </div>
              <div className="cf-tabs" role="radiogroup" aria-label="Ambiente DGII" style={{ border: 0, gap: 8, flexWrap: 'wrap' }}>
                {AMBIENTES.map((a) => (
                  <button
                    key={a.valor}
                    type="button"
                    role="radio"
                    aria-checked={ambiente === a.valor}
                    disabled={bloqueado}
                    className={`cf-btn ${ambiente === a.valor ? 'cf-btn--primary' : 'cf-btn--secondary'}`}
                    onClick={() => setAmbiente(a.valor)}
                  >
                    {a.etiqueta}
                  </button>
                ))}
              </div>
              <p className="mt-4 text-[12px] text-sage-600">
                En producción cada comprobante tiene validez fiscal. Una API key de prueba (<span className="cf-mono">nxc_test_</span>) no sirve aquí.
              </p>
              {avisoPrueba ? (
                <p role="alert" className="mt-3 text-[13px] font-medium text-flame-700">
                  La API key guardada es de pruebas (nxc_test_): no puede emitir en Producción. Reemplázala por una nxc_live_ antes de guardar.
                </p>
              ) : null}
            </section>
          ) : null}

          {esNexConnect ? (
            <section className="cf-sec" aria-labelledby="ecf-key-t">
              <div className="cf-sec__head">
                <div className="cf-sec__eyebrow">{numSeccion('key')}</div>
                <h2 id="ecf-key-t" className="cf-sec__title">API key de NexConnect</h2>
              </div>
              {hayKey ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-forest-900/10 bg-white px-5 py-4">
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="cf-badge cf-badge--activo">Guardada</span>
                    <span className="cf-mono truncate text-[14px] text-forest-900">{config.api_key_hint ?? '••••••••'}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <button
                      type="button"
                      className="cf-btn cf-btn--secondary cf-btn--sm"
                      disabled={bloqueado || reemplazando}
                      onClick={() => setReemplazando(true)}
                    >
                      Reemplazar
                    </button>
                    <button
                      type="button"
                      className="cf-btn cf-btn--secondary cf-btn--sm"
                      style={{ color: 'var(--flame-700)' }}
                      disabled={bloqueado}
                      onClick={() => void quitarKey()}
                    >
                      Quitar
                    </button>
                  </span>
                </div>
              ) : null}
              {mostrarInput ? (
                <div className={hayKey ? 'mt-4' : ''}>
                  <Field label={hayKey ? 'Nueva API key' : 'API key'} error={errores.api_key}>
                    <input
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      className="cf-input cf-mono"
                      placeholder="nxc_test_… o nxc_live_…"
                      value={apiKey}
                      disabled={bloqueado}
                      onChange={(e) => {
                        setApiKey(e.target.value);
                        setErrores({});
                      }}
                    />
                  </Field>
                  {hayKey ? (
                    <button
                      type="button"
                      className="cf-btn cf-btn--ghost cf-btn--sm mt-2"
                      onClick={() => {
                        setReemplazando(false);
                        setApiKey('');
                        setErrores({});
                      }}
                    >
                      Cancelar
                    </button>
                  ) : null}
                </div>
              ) : errores.api_key ? (
                <p role="alert" className="mt-3 text-[13px] font-medium text-flame-700">{errores.api_key}</p>
              ) : null}
              <p className="mt-3 text-[12px] text-sage-600">
                La key no se vuelve a mostrar completa. Empieza por <span className="cf-mono">nxc_test_</span> o <span className="cf-mono">nxc_live_</span>.
                {' '}
                Notificaciones automáticas de estado (webhook): {config.webhook_registered ? 'registradas' : 'sin registrar; los estados se consultan periódicamente'}.
              </p>
            </section>
          ) : null}

          <section className="cf-sec" style={{ borderBottom: 0 }} aria-labelledby="ecf-auto-t">
            <div className="cf-sec__head">
              <div className="cf-sec__eyebrow">{numSeccion('auto')}</div>
              <h2 id="ecf-auto-t" className="cf-sec__title">Emisión automática por cobro</h2>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="cf-toggle" htmlFor="ecf-auto">
                <input
                  id="ecf-auto"
                  type="checkbox"
                  checked={autoActiva}
                  disabled={bloqueado}
                  aria-invalid={errores.ecf_auto_emision ? true : undefined}
                  aria-describedby={['ecf-auto-texto', errores.ecf_auto_emision ? 'ecf-auto-error' : ''].filter(Boolean).join(' ')}
                  onChange={(e) => {
                    setAutoActiva(e.target.checked);
                    setErrores((prev) => ({ ...prev, ecf_auto_emision: '' }));
                  }}
                />
                <span className="cf-toggle__track" aria-hidden="true" />
                <span className="text-[14px] font-medium text-forest-900">Emitir un comprobante automáticamente por cada cobro</span>
              </label>
              {config.ecf_auto_emision && config.ecf_auto_desde ? (
                <span className="text-[12px] text-sage-600">Activa desde {fechaDe(config.ecf_auto_desde)}</span>
              ) : null}
            </div>
            <p id="ecf-auto-texto" className="mt-3 text-[12px] leading-relaxed text-sage-600">
              Cada cobro genera un comprobante por los intereses y la mora. El capital no se factura. No facture a mano esos mismos cobros en NexFacturas.
            </p>
            {errores.ecf_auto_emision ? (
              <p id="ecf-auto-error" role="alert" className="mt-3 text-[13px] font-medium text-flame-700">{errores.ecf_auto_emision}</p>
            ) : null}
            <div className="mt-5 grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-[minmax(0,260px)_minmax(0,160px)]">
              <Field id="ecf-modo" label="Cuándo se emite" error={errores.ecf_modo_emision}>
                <select
                  className="cf-select-line"
                  value={modoEmision}
                  disabled={bloqueado}
                  onChange={(e) => {
                    setModoEmision(e.target.value as ECFModoEmision);
                    setErrores((prev) => ({ ...prev, ecf_modo_emision: '', ecf_hora_cierre: '' }));
                  }}
                >
                  {MODOS_EMISION.map((m) => (
                    <option key={m.valor} value={m.valor}>{m.etiqueta}</option>
                  ))}
                </select>
              </Field>
              {modoEmision === 'cierre_dia' ? (
                <Field id="ecf-hora" label="Hora de cierre" error={errores.ecf_hora_cierre}>
                  <input
                    type="time"
                    className="cf-input cf-mono"
                    value={horaCierre}
                    disabled={bloqueado}
                    onChange={(e) => {
                      setHoraCierre(e.target.value);
                      setErrores((prev) => ({ ...prev, ecf_hora_cierre: '' }));
                    }}
                  />
                </Field>
              ) : null}
            </div>
          </section>
        </div>

        <aside className="col-span-12 space-y-6 lg:col-span-4">
          {hayProbar ? (
            <div className="cf-card" style={{ padding: 22 }}>
              <div className="mb-4 flex items-center justify-between gap-3">
                <span className="font-mono text-[10px] uppercase tracking-widest text-sage-600">Probar conexión</span>
                <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={probando || sucio} onClick={() => void probar()}>
                  {probando ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
                  Probar ahora
                </button>
              </div>
              {sucio ? <p className="mb-2 text-[12px] text-sage-600">Guarda los cambios antes de probar.</p> : null}
              {resultado ? <ResultadoPrueba r={resultado} /> : <p className="text-[12px] text-sage-600">Usa la configuración guardada.</p>}
            </div>
          ) : null}
          <p className="px-1 text-[12px] leading-relaxed text-sage-600">
            Cambiar de proveedor o de ambiente, y guardar o quitar la key, queda en la bitácora.
          </p>
        </aside>
      </div>
    </>,
  );
}
