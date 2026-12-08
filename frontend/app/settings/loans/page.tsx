import { useEffect, useState, type MouseEvent } from 'react';
import { simboloMoneda } from '@/lib/utils/currency';
import { AlertTriangle, ArrowLeft, Loader2 } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { useAvisoSalida } from '@/lib/navigation';
import { PageHeader } from '@/components/cf/PageHeader';
import { ErrorState } from '@/components/ui/error-state';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useIsMobile } from '@/components/layout/useIsMobile';
import { MSticky } from '@/components/mobile';
import { getApiErrorMessage } from '@/lib/api/client';
import { useBorradorPolitica, type CampoPolitica, type CampoCambiado } from './useBorradorPolitica';
import { ValoresPorDefecto } from './secciones/ValoresPorDefecto';
import { Limites } from './secciones/Limites';
import { Mora } from './secciones/Mora';
import { Requisitos } from './secciones/Requisitos';
import { Aprobacion } from './secciones/Aprobacion';
import { Pagos } from './secciones/Pagos';
import { Recordatorios } from './secciones/Recordatorios';
import { RailTipico } from './RailTipico';
import { MonedaSeg } from './MonedaSeg';
import { BloqueoPolitica } from './secciones/campos';

interface SeccionNav {
  id: string;
  nombre: string;
  campos: CampoPolitica[];
}

const SECCIONES: SeccionNav[] = [
  {
    id: 'sl-def',
    nombre: 'Valores por defecto',
    campos: [
      'default_loan_type',
      'default_payment_frequency',
      'default_loan_term_months',
      'default_interest_rate',
      'default_grace_period_days',
      'default_currency',
      'allow_multiple_currencies',
      'supported_currencies',
    ],
  },
  {
    id: 'sl-lim',
    nombre: 'Límites',
    campos: ['min_loan_amount', 'max_loan_amount', 'min_loan_term_months', 'max_loan_term_months', 'min_interest_rate', 'max_interest_rate', 'max_active_loans_per_customer'],
  },
  { id: 'sl-mora', nombre: 'Mora', campos: ['late_fee_type', 'late_fee_fixed_amount', 'late_fee_percentage', 'grace_period_days', 'late_fee_frequency'] },
  {
    id: 'sl-req',
    nombre: 'Requisitos',
    campos: [
      'require_guarantor',
      'guarantor_required_above',
      'require_collateral_default',
      'collateral_required_above',
      'require_credit_score',
      'minimum_credit_score',
      'require_proof_of_income',
      'require_proof_of_address',
      'require_bank_statement',
      'require_employment_letter',
    ],
  },
  {
    id: 'sl-apr',
    nombre: 'Aprobación',
    campos: ['enable_auto_approval', 'auto_approval_max_amount', 'credit_score_for_auto_approval', 'enhanced_verification_amount', 'require_disbursement_approval', 'allow_partial_disbursement'],
  },
  {
    id: 'sl-pag',
    nombre: 'Pagos',
    campos: [
      'enable_cash_payments',
      'enable_bank_transfer_payments',
      'enable_check_payments',
      'enable_mobile_payments',
      'enable_card_payments',
      'early_payoff_min_installments',
      'payment_concept_order',
      'payment_allocation_mode',
      'payment_excess_mode',
    ],
  },
  { id: 'sl-rec', nombre: 'Recordatorios', campos: ['enable_whatsapp_reminders', 'enable_sms_reminders', 'enable_email_reminders', 'reminder_days_before'] },
];

/** «a», «a y b», «a, b y c». */
function unirY(partes: string[]): string {
  if (partes.length <= 1) return partes.join('');
  return `${partes.slice(0, -1).join(', ')} y ${partes[partes.length - 1]}`;
}

function textoBarra(cambios: CampoCambiado[]): string {
  const etiquetas = [...new Set(cambios.map((c) => c.etiqueta))];
  const n = etiquetas.length;
  return `${n} ${n === 1 ? 'cambio sin guardar' : 'cambios sin guardar'} · ${unirY(etiquetas)}`;
}

/** Sección visible para la navegación lateral (la primera que cruza el tercio superior). */
function useSeccionActiva(ids: string[], activo: boolean): [string, (id: string) => void] {
  const [actual, setActual] = useState(ids[0]);
  useEffect(() => {
    if (!activo || typeof IntersectionObserver === 'undefined') return;
    const visibles = new Set<string>();
    const obs = new IntersectionObserver(
      (entradas) => {
        for (const e of entradas) {
          if (e.isIntersecting) visibles.add(e.target.id);
          else visibles.delete(e.target.id);
        }
        const primera = ids.find((id) => visibles.has(id));
        if (primera) setActual(primera);
      },
      { rootMargin: '-80px 0px -60% 0px' },
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) obs.observe(el);
    }
    return () => obs.disconnect();
  }, [ids, activo]);
  return [actual, setActual];
}

const IDS = SECCIONES.map((s) => s.id);

/** Secciones con montos por moneda (cada una con su segmentado). */
type SeccionMonto = 'lim' | 'mora' | 'req' | 'apr';

export default function LoanSettingsPage() {
  const p = useBorradorPolitica();
  const movil = useIsMobile();
  const [confirmar, dialogo] = useConfirm();
  const hayCambios = p.cambios.length > 0 && !p.soloLectura;
  const listo = !!p.borrador;
  const [activa, setActiva] = useSeccionActiva(IDS, listo && !movil);
  const [segs, setSegs] = useState<Partial<Record<SeccionMonto, string>>>({});

  // «Falta el monto de mora en US$.»: el segmentado de 03 pasa a esa moneda.
  const [errorMoraVisto, setErrorMoraVisto] = useState(p.monedaMoraError);
  if (errorMoraVisto !== p.monedaMoraError) {
    setErrorMoraVisto(p.monedaMoraError);
    if (p.monedaMoraError) setSegs((s) => ({ ...s, mora: p.monedaMoraError!.moneda }));
  }

  const cambiarMoneda = async (nueva: string) => {
    if (!p.borrador || nueva === p.borrador.default_currency) return;
    const ok = await confirmar({
      title: `Los montos de ${simboloMoneda(p.borrador.default_currency)} se guardan aparte y los préstamos que ya existen no cambian. ¿Cambiar la moneda por defecto a ${simboloMoneda(nueva)}?`,
      confirmLabel: 'Cambiar la moneda',
      cancelLabel: 'Cancelar',
    });
    if (ok) p.setMonedaDefecto(nueva);
  };

  useAvisoSalida(hayCambios, () =>
    confirmar({
      title: 'Tienes cambios sin guardar. ¿Salir sin guardar?',
      confirmLabel: 'Salir sin guardar',
      cancelLabel: 'Seguir editando',
      variant: 'destructive',
    }),
  );

  const irA = (e: MouseEvent<HTMLAnchorElement>, id: string) => {
    e.preventDefault();
    setActiva(id);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const volver = (
    <Link href="/settings" className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-sage-600 hover:text-forest-900">
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
      Configuración
    </Link>
  );
  const encabezado = (
    <PageHeader
      eyebrow={<>Configuración &nbsp;—&nbsp; aplica a los préstamos nuevos</>}
      title="Políticas de préstamos"
      subtitle="Los préstamos que ya existen conservan sus condiciones. Los cambios valen desde que guardas."
    />
  );

  if (p.errorCarga && !p.borrador) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <div className="mx-auto max-w-[1400px]">
          {volver}
          {encabezado}
          <ErrorState message={getApiErrorMessage(p.errorCarga)} onRetry={() => void p.recargar()} />
        </div>
      </main>
    );
  }

  if (!p.borrador) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8" aria-busy="true">
        <p className="py-16 text-center text-[13px] text-sage-600">Cargando políticas…</p>
      </main>
    );
  }

  const cambiados = new Set(p.cambios.map((c) => c.campo));
  const props = { borrador: p.borrador, set: p.set, antes: p.antes, soloLectura: p.soloLectura, errores: p.errores, moneda: p.moneda };
  /** Props de una sección con montos: los de la moneda de su segmentado (si ya no se admite, la de por defecto). */
  const conMoneda = (sec: SeccionMonto, usaSeg = true) => {
    const elegida = segs[sec];
    const moneda = usaSeg && elegida && p.monedas.includes(elegida) ? elegida : p.moneda;
    const seg = <MonedaSeg monedas={p.monedas} valor={moneda} onCambio={(m) => setSegs((s) => ({ ...s, [sec]: m }))} />;
    return { ...p.vista(moneda)!, seg };
  };

  const barra = hayCambios ? (
    <div className={`cf-save-bar cf-edit-savebar${movil ? ' cf-save-bar--movil' : ''}`} role="region" aria-label="Cambios sin guardar">
      <span className="cf-save-bar__status">
        <span className="h-2 w-2 shrink-0 rounded-full bg-sun-500" aria-hidden="true" />
        <span className="truncate">{textoBarra(p.cambios)}</span>
      </span>
      <span className="cf-save-bar__actions">
        <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={p.guardando} onClick={p.descartar}>
          Descartar
        </button>
        <button type="button" className="cf-btn cf-btn--sun cf-btn--sm" disabled={p.guardando} onClick={() => void p.guardar()}>
          {p.guardando ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
          Guardar cambios
        </button>
      </span>
    </div>
  ) : null;

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 pt-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] pb-8">
        {volver}
        {encabezado}

        {p.resumenError ? (
          <div role="alert" className="cf-alert-flame mb-6">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 break-words">
              <strong className="font-display font-semibold">No se guardaron los cambios.</strong> {p.resumenError}
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-12 gap-x-10 gap-y-8">
          {movil ? null : (
            <nav className="col-span-12 hidden lg:col-span-2 lg:block" aria-label="Secciones">
              <ol className="sticky top-20 space-y-1 text-[13px]">
                {SECCIONES.map((s) => {
                  const conCambios = s.campos.some((c) => cambiados.has(c));
                  return (
                    <li key={s.id}>
                      <a
                        href={`#${s.id}`}
                        className="cf-sec-nav"
                        aria-current={activa === s.id ? 'location' : undefined}
                        onClick={(e) => irA(e, s.id)}
                      >
                        <span>{s.nombre}</span>
                        {conCambios ? <span className="cf-sec-nav__dot" aria-label="con cambios" /> : null}
                      </a>
                    </li>
                  );
                })}
              </ol>
            </nav>
          )}

          <div className="col-span-12 min-w-0 lg:col-span-7">
            <BloqueoPolitica.Provider value={p.soloLectura || p.guardando}>
              <ValoresPorDefecto {...props} onMonedaDefecto={(m) => void cambiarMoneda(m)} />
              <Limites {...conMoneda('lim')} />
              <Mora {...conMoneda('mora', p.borrador.late_fee_type === 'fixed')} />
              <Requisitos {...conMoneda('req')} />
              <Aprobacion {...conMoneda('apr')} />
              <Pagos {...props} />
              <Recordatorios {...props} />
            </BloqueoPolitica.Provider>
          </div>

          <aside className="col-span-12 lg:col-span-3" data-testid="rail-politica">
            {p.original ? <RailTipico borrador={p.borrador} original={p.original} moneda={p.moneda} /> : null}
          </aside>
        </div>
      </div>

      {barra ? movil ? <MSticky>{barra}</MSticky> : barra : null}
      {dialogo}
    </main>
  );
}
