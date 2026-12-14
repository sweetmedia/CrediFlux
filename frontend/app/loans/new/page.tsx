import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight } from 'lucide-react';
import { toast } from 'sonner';
import { useRouter, useSearchParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { PageHeader } from '@/components/cf/PageHeader';
import { Stepper } from '@/components/cf/Stepper';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useConfig } from '@/lib/contexts/ConfigContext';
import { collateralsAPI, collectionsAPI, loansAPI } from '@/lib/api/loans';
import { customersAPI } from '@/lib/api/customers';
import { tenantsAPI } from '@/lib/api/tenants';
import { contractTemplatesAPI, type ContractTemplate } from '@/lib/api/contracts';
import { apiFieldErrors } from '@/lib/api/errors';
import { cleanPayload } from '@/lib/forms/clean-payload';
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';
import { useSource } from '@/app/customers/[id]/use-source';
import { listaNi, parseMoney, toE164 } from '@/app/customers/new/schema';
import {
  CONTRACT_STATUS_LABEL,
  LOAN_FIELD_STEP,
  LOAN_LABELS,
  STEPS,
  STEP_DESC,
  applicableTemplates,
  buildCollateralBody,
  buildLoanPayload,
  graciaPolitica,
  defaultTemplate,
  emptyDraft,
  emptyGuarantor,
  guarantorStarted,
  num,
  perMonthOf,
  plazoPolitica,
  monedaDe,
  NO_SE_COMPARA,
  politicaEn,
  prefillFromParams,
  validateStep,
  type GuarantorDraft,
  type LoanDraft,
  type LoanPolicy,
} from './schema';
import { useLoanDraft } from './useLoanDraft';
import { useCalculations } from './useCalculations';
import { Cliente, type CustomerProfile } from './steps/Cliente';
import { Prestamo } from './steps/Prestamo';
import { Terminos } from './steps/Terminos';
import { Garantias } from './steps/Garantias';
import { Garantes } from './steps/Garantes';
import { Revision } from './steps/Revision';

const hora = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** Etiquetas de los errores de garantías y garantes (para el aviso tras crear). */
const SECONDARY_LABELS: Record<string, string> = {
  collateral_type: 'Tipo de garantía',
  description: 'Descripción',
  estimated_value: 'Valor tasado',
  metadata: 'Datos de la garantía',
  photos: 'Foto',
  first_name: 'Nombre',
  last_name: 'Apellidos',
  id_number: 'Documento',
  id_type: 'Tipo de documento',
  phone: 'Teléfono',
  address: 'Dirección',
  relationship: 'Relación',
  monthly_income: 'Ingreso mensual',
  date_of_birth: 'Fecha de nacimiento',
  loan: 'Préstamo',
};

function omit<T extends Record<string, unknown>>(obj: T, ...keys: string[]): T {
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
}

export default function NewLoanPage() {
  const router = useRouter();
  const params = useSearchParams();
  const { user, tenant } = useAuth();
  const fromContract = params.get('from') === 'contract';

  const [inicio] = useState(() => prefillFromParams(new URLSearchParams(params.toString()), emptyDraft()));
  const [form, setForm] = useState<LoanDraft>(inicio.draft);
  const [step, setStep] = useState(0);
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({});
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<{ text: string; porCampo: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [sinPlantillaServidor, setSinPlantillaServidor] = useState(false);
  const [gForm, setGForm] = useState<GuarantorDraft>(emptyGuarantor);

  // ---------------------------------------------------------------- borrador
  const tenantKey = tenant?.id != null ? String(tenant.id) : user?.tenant != null ? String(user.tenant) : typeof window !== 'undefined' ? window.location.hostname : 'local';
  const { draft: stored, save, discard } = useLoanDraft(tenantKey);
  const [decided, setDecided] = useState(false);
  const [dirty, setDirty] = useState(false);
  const offer = !decided && stored ? stored : null;

  useEffect(() => {
    if (!dirty || (!decided && stored)) return;
    const t = window.setTimeout(() => {
      save({ form, step });
      setDecided(true);
    }, 500);
    return () => window.clearTimeout(t);
    // `save` es estable por tenant; el borrador se guarda cuando cambia el formulario o el paso.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, step, dirty]);

  const retomar = () => {
    if (!stored) return;
    setForm({ ...emptyDraft(), ...stored.form, collaterals: stored.form.collaterals ?? [], guarantors: stored.form.guarantors ?? [] });
    setStep(Math.min(Math.max(0, stored.step ?? 0), STEPS.length - 1));
    setDecided(true);
  };
  const descartarBorrador = () => {
    discard();
    setDecided(true);
  };

  // ------------------------------------------------------------------ fuentes
  const policySrc = useSource<LoanPolicy | null>(() => tenantsAPI.getSettings() as Promise<LoanPolicy>, null, 'politica');
  const politicaCargada = policySrc.data !== null;
  // Sin política cargada, la moneda es la por defecto de la configuración de la financiera (como
  // en la calculadora), no RD$; los topes, tasas y gracia siguen sin definir.
  const monedaConfig = useConfig().config.currency || 'DOP';
  const sinPolitica = useMemo<LoanPolicy>(() => ({ default_currency: monedaConfig }), [monedaConfig]);
  const policy = policySrc.data ?? sinPolitica;
  const profileSrc = useSource<CustomerProfile | null>(
    form.customer
      ? () =>
          // 404 = el cliente ya no existe (p. ej. en un borrador viejo): null, no un error con «Reintentar».
          (customersAPI.getCustomer(form.customer) as Promise<CustomerProfile>).catch((err: { response?: { status?: number } }) => {
            if (err?.response?.status === 404) return null;
            throw err;
          })
      : null,
    null,
    form.customer,
  );
  const profile = profileSrc.status === 'ok' ? profileSrc.data : null;
  const [clienteAviso, setClienteAviso] = useState<string | null>(null);
  const clienteNoExiste = profileSrc.status === 'ok' && profileSrc.data === null && !!form.customer;
  useEffect(() => {
    if (!clienteNoExiste) return;
    setClienteAviso(`El cliente${form.customer_name ? ` ${form.customer_name}` : ''} ya no existe o no está disponible. Elige otro cliente.`);
    setForm((f) => ({ ...f, customer: '', customer_name: '' }));
    setStep(0);
  }, [clienteNoExiste, form.customer_name]);
  const templatesSrc = useSource<ContractTemplate[]>(
    () => contractTemplatesAPI.getTemplates({ is_active: true, page_size: 100 }).then((r) => r.results ?? []),
    [],
    'plantillas',
  );
  const applicable = useMemo(() => applicableTemplates(templatesSrc.data, form.loan_type), [templatesSrc.data, form.loan_type]);

  // Tasa por defecto de la política si nadie la puso (calculadora o borrador).
  useEffect(() => {
    const def = num(policy?.default_interest_rate);
    if (def !== null) setForm((f) => (f.interest_rate === '' ? { ...f, interest_rate: String(def) } : f));
  }, [policy]);

  // Plantilla: la por defecto del tipo, salvo que la elegida siga aplicando.
  useEffect(() => {
    if (templatesSrc.status !== 'ok') return;
    setForm((f) => {
      if (applicable.some((t) => t.id === f.contract_template)) return f;
      const id = defaultTemplate(templatesSrc.data, f.loan_type)?.id ?? '';
      return id === f.contract_template ? f : { ...f, contract_template: id };
    });
  }, [applicable, templatesSrc.status, templatesSrc.data]);

  // Nombre del cliente para el borrador (al retomarlo se ve sin esperar la ficha).
  useEffect(() => {
    if (profile?.full_name) setForm((f) => (f.customer_name === profile.full_name ? f : { ...f, customer_name: profile.full_name }));
  }, [profile?.full_name]);

  const moneda = monedaDe(form, policy);
  // Sin política no se sabe la moneda: cálculo y préstamo van sin ella (el servidor usa la por defecto).
  const monedaApi = politicaCargada ? moneda : '';
  const calc = useCalculations({ ...form, moneda: monedaApi });
  const elegido = calc.status === 'ok' ? calc.byMethod[form.interest_type] : undefined;

  // ------------------------------------------------------------------ edición
  const set = useCallback(<K extends keyof LoanDraft>(key: K, value: LoanDraft[K]) => {
    setForm((d) => ({ ...d, [key]: value }));
    setDirty(true);
    const k = key as string;
    setClientErrors((e) => (k in e ? omit(e, k) : e));
    setServerErrors((e) => (k in e ? omit(e, k) : e));
    if (k === 'loan_type') setSinPlantillaServidor(false);
    // Los topes del monto cambian con la moneda.
    if (k === 'moneda') {
      setClientErrors((e) => ('principal_amount' in e ? omit(e, 'principal_amount') : e));
      setServerErrors((e) => ('principal_amount' in e ? omit(e, 'principal_amount') : e));
    }
  }, []);

  const errors = useMemo(() => ({ ...clientErrors, ...serverErrors }), [clientErrors, serverErrors]);

  const goTo = (n: number) => {
    setStep(n);
    setDirty(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const erroresDelPaso = (s: number): Record<string, string> => {
    const e = validateStep(s + 1, form, policy);
    if (s === 2 && Object.keys(e).length === 0 && calc.status !== 'ok') {
      e.calc = calc.status === 'error' ? 'No se pudo calcular la cuota; reintenta antes de seguir.' : 'Espera a que termine el cálculo de la cuota.';
    }
    if (s === 4 && guarantorStarted(gForm)) e['guarantor-form'] = 'Pulsa «Agregar garante» o deja el formulario vacío.';
    return e;
  };

  const next = () => {
    const e = erroresDelPaso(step);
    setClientErrors(e);
    if (Object.keys(e).length) {
      const first = Object.keys(e)[0];
      requestAnimationFrame(() => document.getElementById(first)?.focus());
      return;
    }
    goTo(step + 1);
  };
  const back = () => goTo(Math.max(0, step - 1));

  const sinPlantilla = sinPlantillaServidor || (templatesSrc.status === 'ok' && applicable.length === 0);

  // ------------------------------------------------------------------- crear
  const crear = async () => {
    for (let s = 0; s < 5; s++) {
      const e = erroresDelPaso(s);
      if (Object.keys(e).length) {
        setClientErrors(e);
        goTo(s);
        return;
      }
    }
    if (sinPlantilla || !elegido) return;

    setSaving(true);
    setBanner(null);
    setServerErrors({});

    let loan: { id: string; contract?: { contract_number: string; status: string } };
    try {
      const payload = buildLoanPayload(form, {
        payment_amount: elegido.payment_amount,
        moneda: monedaApi,
        graciaDias: graciaPolitica(policy),
        loan_officer: user?.tenant != null ? user.id : undefined,
      });
      loan = (await loansAPI.createLoan(payload as never)) as unknown as typeof loan;
    } catch (err) {
      const r = apiFieldErrors(err, LOAN_LABELS);
      if (r.code === 'sin_plantilla') setSinPlantillaServidor(true);
      const porCampo: Record<string, string> = {};
      for (const [key, msg] of Object.entries(r.fields)) {
        if (LOAN_FIELD_STEP[key]) porCampo[key] = `${LOAN_LABELS[key]}: ${msg}`;
      }
      setServerErrors(porCampo);
      setBanner(r.summary ? { text: r.summary, porCampo: Object.keys(r.fields).length > 0 } : null);
      const pasos = Object.keys(porCampo).map((k) => LOAN_FIELD_STEP[k]);
      if (pasos.length) goTo(Math.min(...pasos) - 1);
      setSaving(false);
      return;
    }

    // La solicitud y su contrato ya existen: lo que falle de aquí en adelante no los pierde.
    const [garantias, garantes] = await Promise.all([
      Promise.allSettled(form.collaterals.map((c) => collateralsAPI.createCollateral(buildCollateralBody(c, loan.id) as never))),
      Promise.allSettled(
        form.guarantors.map((g) =>
          collectionsAPI.createGuarantor(
            cleanPayload({
              loan: loan.id,
              first_name: g.first_name.trim(),
              last_name: g.last_name.trim(),
              id_type: g.id_type,
              id_number: g.id_number.trim(),
              date_of_birth: g.date_of_birth,
              phone: toE164(g.phone),
              address: g.address.trim(),
              employer_name: g.employer_name.trim(),
              occupation: g.occupation.trim(),
              monthly_income: parseMoney(g.monthly_income),
              relationship: g.relationship,
            }),
          ),
        ),
      ),
    ]);
    const rechazos = (rs: PromiseSettledResult<unknown>[]) => rs.filter((x): x is PromiseRejectedResult => x.status === 'rejected');
    const malGarantias = rechazos(garantias);
    const malGarantes = rechazos(garantes);
    const faltan = [
      malGarantias.length ? `${malGarantias.length} de ${garantias.length} ${garantias.length === 1 ? 'garantía' : 'garantías'}` : null,
      malGarantes.length ? `${malGarantes.length} de ${garantes.length} ${garantes.length === 1 ? 'garante' : 'garantes'}` : null,
    ].filter((x): x is string => !!x);
    const primerRechazo = [...malGarantias, ...malGarantes][0];
    const primerMotivo = primerRechazo ? apiFieldErrors(primerRechazo.reason, SECONDARY_LABELS).summary : null;

    const c = loan.contract;
    const base = c ? `Solicitud creada · contrato ${c.contract_number} ${CONTRACT_STATUS_LABEL[c.status] ?? c.status}` : 'Solicitud creada';
    if (faltan.length) toast.warning(`${base}, pero no se guardaron ${listaNi(faltan)}`, primerMotivo ? { description: primerMotivo } : undefined);
    else toast.success(base);
    discard();
    router.push(`/loans/${loan.id}`);
  };

  // -------------------------------------------------------------------- rail
  const monto = parseMoney(form.principal_amount);
  const ingreso = profile?.monthly_income ? Number(profile.monthly_income) : 0;
  // El ingreso va en su propia moneda (sin ella, la por defecto): con otra, no se divide.
  const ingresoComparable = (profile?.monthly_income_currency || policy?.default_currency || 'DOP') === moneda;
  const cuotaMensual = elegido ? elegido.payment_amount * perMonthOf(form.payment_frequency) : 0;
  const pct = Math.round(((step + 1) / STEPS.length) * 100);
  const simbolo = simboloMoneda(moneda);
  const maxMonto = num(politicaEn(policy, moneda)?.max_loan_amount);
  const maxTasa = num(policy?.max_interest_rate);
  const minPlazo = num(policy?.min_loan_term_months);
  const maxPlazo = num(policy?.max_loan_term_months);
  const tasa = form.interest_rate === '' ? NaN : Number(form.interest_rate);
  const plazo = Number(form.term_months);
  const check = (ok: boolean | null, valor: string) => (ok === null ? valor : `${ok ? '✓' : '✕'} ${valor}`);

  const stepProps = { draft: form, set, errors, policy, disabled: saving };

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <Link href="/loans" className="inline-flex items-center gap-1.5 text-[12px] text-sage-600 hover:text-forest-900 transition-colors mb-5">
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          Préstamos
        </Link>
        <PageHeader
          eyebrow="Originación — solicitud nueva · se guarda como borrador"
          title="Nuevo préstamo"
          subtitle={STEP_DESC[step]}
          actions={
            <>
              {decided && stored ? (
                <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-sage-600 mr-2">
                  <span className="cf-live" aria-hidden="true" />
                  Borrador guardado {hora(stored.savedAt)}
                </span>
              ) : null}
              <button
                type="button"
                className="cf-btn cf-btn--secondary"
                onClick={() => {
                  discard();
                  router.push('/loans');
                }}
              >
                Descartar
              </button>
            </>
          }
        />

        {offer ? (
          <div role="region" aria-label="Borrador sin terminar" className="record mt-6 flex flex-wrap items-center justify-between gap-3 text-[13px]">
            <span className="min-w-0">
              Tienes una solicitud sin terminar{offer.form.customer_name ? ` para ${offer.form.customer_name}` : ''}, guardada a las {hora(offer.savedAt)}.
            </span>
            <span className="flex gap-2">
              <button type="button" className="cf-btn cf-btn--primary cf-btn--sm" onClick={retomar}>
                Continuar borrador
              </button>
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={descartarBorrador}>
                Descartar
              </button>
            </span>
          </div>
        ) : null}

        <div className="py-6 min-w-0 max-w-full">
          <Stepper steps={STEPS} current={step} onStep={goTo} label="Pasos de la solicitud" />
        </div>

        {inicio.aviso ? <p className="mb-4 text-[12px] text-sage-600">{inicio.aviso}</p> : null}

        {banner ? (
          <div role="alert" className="rounded border border-flame-500/30 bg-flame-100 p-4 mb-8 flex items-start gap-2 text-[12px] text-forest-900">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 mt-0.5 shrink-0 text-flame-600" />
            <div className="min-w-0 break-words">
              <strong className="font-display font-semibold">No se pudo crear la solicitud.</strong>{' '}
              <span>{banner.porCampo ? `Revise: ${banner.text}` : banner.text}</span>
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-10 cf-rule-t pt-8">
          <section className="lg:col-span-2 min-w-0">
            {step === 0 ? (
              <Cliente
                draft={form}
                errors={errors}
                fromContract={fromContract}
                profile={{
                  status: profileSrc.status === 'denied' ? 'idle' : profileSrc.status,
                  data: profile,
                  retry: profileSrc.retry,
                }}
                notice={clienteAviso}
                onSelect={(c) => {
                  setClienteAviso(null);
                  set('customer', c.id);
                  set('customer_name', c.full_name);
                }}
                onClear={() => {
                  set('customer', '');
                  set('customer_name', '');
                }}
              />
            ) : null}
            {step === 1 ? <Prestamo {...stepProps} officer={user?.full_name ?? ''} /> : null}
            {step === 2 ? <Terminos {...stepProps} calc={calc} /> : null}
            {step === 3 ? <Garantias {...stepProps} /> : null}
            {step === 4 ? (
              <Garantes
                {...stepProps}
                form={gForm}
                updateForm={(fn) => {
                  setGForm(fn);
                  setClientErrors((e) => ('guarantor-form' in e ? omit(e, 'guarantor-form') : e));
                }}
              />
            ) : null}
            {step === 5 ? (
              <Revision
                {...stepProps}
                profile={profile}
                calc={elegido}
                fromContract={fromContract}
                sinPlantillaServidor={sinPlantillaServidor}
                templates={{
                  status: templatesSrc.status === 'denied' ? 'error' : templatesSrc.status,
                  applicable,
                  retry: () => {
                    setSinPlantillaServidor(false);
                    templatesSrc.retry();
                  },
                }}
                onEdit={goTo}
              />
            ) : null}

            <div className="mt-10 pt-6 cf-rule-t flex flex-wrap items-center justify-between gap-3">
              <button type="button" className="cf-btn cf-btn--ghost" onClick={back} style={{ visibility: step === 0 ? 'hidden' : 'visible' }}>
                <ArrowLeft aria-hidden="true" />
                Atrás
              </button>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="cf-btn cf-btn--secondary"
                  onClick={() => {
                    save({ form, step });
                    setDecided(true);
                    toast.success('Borrador guardado');
                  }}
                >
                  Guardar borrador
                </button>
                {step < STEPS.length - 1 ? (
                  <button type="button" className="cf-btn cf-btn--primary cf-btn--lg" onClick={next}>
                    Continuar
                    <ArrowRight aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="cf-btn cf-btn--sun cf-btn--lg"
                    onClick={crear}
                    disabled={saving || sinPlantilla || templatesSrc.status === 'loading'}
                  >
                    {saving ? 'Creando…' : 'Crear solicitud'}
                  </button>
                )}
              </div>
            </div>
          </section>

          <aside className="lg:sticky lg:top-20 self-start space-y-8 min-w-0">
            <section aria-label="Expediente">
              <div className="rail-h">
                <span>Expediente</span>
                <span className="cf-mono">{pct}%</span>
              </div>
              <div className="h-[3px] bg-forest-900/[0.08] mt-3" aria-hidden="true">
                <div className="h-full" style={{ background: 'var(--tenant-primary, rgb(var(--bg-forest-900)))', width: `${pct}%` }} />
              </div>
              <dl className="dl mt-3">
                <div>
                  <dt>Cliente</dt>
                  <dd className="truncate">{profile?.full_name || form.customer_name || '—'}</dd>
                </div>
                <div>
                  <dt>Monto</dt>
                  <dd className="cf-mono">{monto ? formatMoney(monto, `${simbolo} `) : '—'}</dd>
                </div>
                <div>
                  <dt>Cuota estimada</dt>
                  <dd className="cf-mono font-medium">{elegido ? formatMoney(elegido.payment_amount, `${simbolo} `) : '—'}</dd>
                </div>
                <div>
                  <dt>Plazo</dt>
                  <dd>{elegido ? <><span className="cf-mono">{elegido.schedule.length}</span> cuotas</> : '—'}</dd>
                </div>
                <div>
                  <dt>Cuota / ingreso</dt>
                  {ingresoComparable ? (
                    <dd className="cf-mono">{ingreso && cuotaMensual ? `${((cuotaMensual / ingreso) * 100).toFixed(1)}%` : '—'}</dd>
                  ) : (
                    <dd className="cf-mono" title={NO_SE_COMPARA}>
                      —<span className="block font-sans text-[11px] text-sage-600">{NO_SE_COMPARA}</span>
                    </dd>
                  )}
                </div>
                <div>
                  <dt>Garantía</dt>
                  <dd>{step >= 3 ? (form.collaterals.length ? `${form.collaterals.length}` : 'Sin garantía') : '—'}</dd>
                </div>
                <div>
                  <dt>Garantes</dt>
                  <dd>{step >= 4 ? form.guarantors.length : '—'}</dd>
                </div>
              </dl>
            </section>
            <section aria-label="Política de la financiera">
              <div className="rail-h">
                <span>Política</span>
              </div>
              {policySrc.status === 'error' ? (
                <p className="mt-3 text-[12px] text-sage-700">
                  No se pudo cargar la política.{' '}
                  <button type="button" className="underline" onClick={policySrc.retry}>
                    Reintentar
                  </button>
                </p>
              ) : (
                <ul className="mt-3 space-y-2 text-[12px]">
                  <li className="flex justify-between gap-3">
                    <span className="text-sage-600">Monto máx.</span>
                    <span className="cf-mono text-right">
                      {maxMonto === null ? 'Sin tope' : check(monto ? monto <= maxMonto : null, formatMoney(maxMonto, `${simbolo} `, 0))}
                    </span>
                  </li>
                  <li className="flex justify-between gap-3">
                    <span className="text-sage-600">Tasa máx.</span>
                    <span className="cf-mono text-right">
                      {maxTasa === null ? 'Sin tope' : check(Number.isFinite(tasa) ? tasa <= maxTasa : null, `${maxTasa}% mensual`)}
                    </span>
                  </li>
                  <li className="flex justify-between gap-3">
                    <span className="text-sage-600">Plazo</span>
                    <span className="cf-mono text-right">
                      {check(
                        Number.isInteger(plazo) && plazo > 0 ? (minPlazo === null || plazo >= minPlazo) && (maxPlazo === null || plazo <= maxPlazo) : null,
                        minPlazo === null && maxPlazo === null ? 'Sin tope' : plazoPolitica(minPlazo, maxPlazo),
                      )}
                    </span>
                  </li>
                </ul>
              )}
            </section>
            <p className="text-[12px] text-sage-600">Se creará en estado Por aprobar, con su contrato pendiente de firma.</p>
          </aside>
        </div>
      </div>
    </main>
  );
}
