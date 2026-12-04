import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';
import { useRouter } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { PageHeader } from '@/components/cf/PageHeader';
import { Stepper } from '@/components/cf/Stepper';
import { cedulaAPI, type CedulaLookupResult } from '@/lib/api/cedula';
import { customersAPI, referencesAPI, type GuarantorCheckResult } from '@/lib/api/customers';
import { contactsAPI } from '@/lib/api/contacts';
import { apiFieldErrors } from '@/lib/api/errors';
import {
  CUSTOMER_FIELD_STEP,
  CUSTOMER_LABELS,
  MARITAL_OPTIONS,
  STEPS,
  buildCustomerPayload,
  emptyDraft,
  filledReferences,
  idNumberForApi,
  listaNi,
  toE164,
  validateStep,
  type CustomerDraft,
} from './schema';
import { Identidad, type LookupStatus } from './steps/Identidad';
import { Personales } from './steps/Personales';
import { Laboral } from './steps/Laboral';
import { Referencias } from './steps/Referencias';
import { Confirmar } from './steps/Confirmar';

/** Campos del borrador que se llenan desde el padrón (y quedan con candado). */
type PadronKey = 'first_name' | 'apellido1' | 'apellido2' | 'date_of_birth' | 'gender' | 'birth_place';

/** Campo de la API → campo del formulario donde se muestra su error. */
const ERROR_FIELD_ALIAS: Record<string, string> = { last_name: 'apellido1', middle_name: 'first_name' };

function padronValues(p: CedulaLookupResult): Partial<Pick<CustomerDraft, PadronKey | 'marital_status'>> {
  const nombres = (p.nombres || [p.first_name, p.middle_name].filter(Boolean).join(' ')).trim();
  const out: Partial<Pick<CustomerDraft, PadronKey | 'marital_status'>> = {};
  if (nombres) out.first_name = nombres;
  if (p.apellido1) out.apellido1 = p.apellido1.trim();
  if (p.apellido2) out.apellido2 = p.apellido2.trim();
  if (p.fecha_nacimiento) out.date_of_birth = p.fecha_nacimiento.slice(0, 10);
  if (p.sexo === 'M' || p.sexo === 'F') out.gender = p.sexo;
  if (p.lugar_nacimiento) out.birth_place = p.lugar_nacimiento.trim();
  if (p.estado_civil && MARITAL_OPTIONS.some((o) => o.value === p.estado_civil)) out.marital_status = p.estado_civil;
  return out;
}

export default function NewCustomerPage() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<CustomerDraft>(emptyDraft);
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({});
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<{ text: string; porCampo: boolean } | null>(null);
  const [saving, setSaving] = useState(false);

  const [lookup, setLookup] = useState<LookupStatus>('idle');
  const [padron, setPadron] = useState<CedulaLookupResult | null>(null);
  const [locked, setLocked] = useState<ReadonlySet<string>>(new Set());
  const [guarantor, setGuarantor] = useState<GuarantorCheckResult | null>(null);
  const lookupSeq = useRef(0);
  const lastLookup = useRef('');
  const lockedRef = useRef<ReadonlySet<string>>(locked);

  const set = useCallback(<K extends keyof CustomerDraft>(key: K, value: CustomerDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    const k = key as string;
    setClientErrors((e) => (k in e ? omit(e, k) : e));
    setServerErrors((e) => {
      const apiKeys = Object.entries(ERROR_FIELD_ALIAS).filter(([, f]) => f === k).map(([a]) => a);
      const keys = [k, ...apiKeys].filter((x) => x in e);
      return keys.length ? omit(e, ...keys) : e;
    });
  }, []);

  /** Quita lo que vino del padrón (al cambiar de cédula o de tipo). */
  const clearPadron = useCallback(() => {
    lookupSeq.current += 1;
    lastLookup.current = '';
    const prev = lockedRef.current;
    if (prev.size) {
      setDraft((d) => {
        const next = { ...d } as Record<string, unknown>;
        prev.forEach((k) => {
          next[k] = '';
        });
        return next as unknown as CustomerDraft;
      });
    }
    lockedRef.current = new Set();
    setLocked(lockedRef.current);
    setPadron(null);
    setGuarantor(null);
    setLookup('idle');
  }, []);

  const cleanId = idNumberForApi(draft);
  const isCedula = draft.id_type === 'cedula';

  const runLookup = useCallback(async (cedula: string) => {
    const seq = ++lookupSeq.current;
    lastLookup.current = cedula;
    setLookup('loading');
    const [padronRes, garanteRes] = await Promise.allSettled([
      cedulaAPI.validate(cedula),
      customersAPI.guarantorCheck(cedula),
    ]);
    if (seq !== lookupSeq.current) return; // ya cambió la cédula
    setGuarantor(garanteRes.status === 'fulfilled' ? garanteRes.value : null);
    if (padronRes.status === 'rejected') {
      setLookup('error');
      return;
    }
    const p = padronRes.value;
    if (!p.found) {
      setPadron(null);
      setLookup('notfound');
      return;
    }
    const values = padronValues(p);
    setPadron(p);
    setDraft((d) => ({ ...d, ...values }));
    lockedRef.current = new Set(Object.keys(values).filter((k) => k !== 'marital_status'));
    setLocked(lockedRef.current);
    setLookup('found');
  }, []);

  // Cédula completa → padrón y garantías. Si cambia, lo del padrón se borra.
  useEffect(() => {
    if (lastLookup.current && lastLookup.current !== cleanId) clearPadron();
    if (isCedula && /^\d{11}$/.test(cleanId) && lastLookup.current !== cleanId) void runLookup(cleanId);
  }, [cleanId, isCedula, clearPadron, runLookup]);

  const errors = useMemo(() => {
    const out: Record<string, string> = { ...clientErrors };
    for (const [key, msg] of Object.entries(serverErrors)) out[ERROR_FIELD_ALIAS[key] ?? key] = msg;
    return out;
  }, [clientErrors, serverErrors]);

  const goTo = (n: number) => {
    setStep(n);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const next = () => {
    const e = validateStep(step, draft);
    setClientErrors(e);
    if (Object.keys(e).length) {
      const first = Object.keys(e)[0];
      requestAnimationFrame(() => document.getElementById(first)?.focus());
      return;
    }
    goTo(step + 1);
  };
  const back = () => goTo(Math.max(0, step - 1));

  const crear = async () => {
    // Por si se editó un paso anterior desde el resumen y quedó incompleto.
    for (let s = 0; s < 4; s++) {
      const e = validateStep(s, draft);
      if (Object.keys(e).length) {
        setClientErrors(e);
        goTo(s);
        return;
      }
    }

    setSaving(true);
    setBanner(null);
    setServerErrors({});

    let customerId: string;
    try {
      const customer = await customersAPI.createCustomer(buildCustomerPayload(draft));
      customerId = customer.id;
    } catch (err) {
      const r = apiFieldErrors(err, CUSTOMER_LABELS);
      const porCampo: Record<string, string> = {};
      for (const [key, msg] of Object.entries(r.fields)) {
        if (CUSTOMER_FIELD_STEP[key]) porCampo[key] = `${CUSTOMER_LABELS[key]}: ${msg}`;
      }
      setServerErrors(porCampo);
      setBanner(r.summary ? { text: r.summary, porCampo: Object.keys(r.fields).length > 0 } : null);
      const pasos = Object.keys(porCampo).map((k) => CUSTOMER_FIELD_STEP[k]);
      if (pasos.length) goTo(Math.min(...pasos) - 1);
      setSaving(false);
      return;
    }

    // El cliente ya existe: lo que falle de aquí en adelante no lo pierde.
    const telefonos = [
      { phone: toE164(draft.phone), phone_type: 'landline' as const, is_primary: true, is_whatsapp: draft.phone_whatsapp },
      { phone: toE164(draft.alternate_phone), phone_type: 'mobile' as const, is_primary: false, is_whatsapp: draft.alternate_whatsapp },
      { phone: toE164(draft.work_phone), phone_type: 'work' as const, is_primary: false, is_whatsapp: false },
    ].filter((p) => p.phone);
    const refs = filledReferences(draft);

    const [tels, correo, referencias] = await Promise.all([
      Promise.allSettled(telefonos.map((p) => contactsAPI.createPhone({ customer: customerId, ...p }))),
      Promise.allSettled(
        draft.email.trim()
          ? [contactsAPI.createEmail({ customer: customerId, email: draft.email.trim(), email_type: 'personal', is_primary: true })]
          : [],
      ),
      Promise.allSettled(
        refs.map((r) =>
          referencesAPI.create({
            customer: customerId,
            full_name: r.full_name.trim(),
            phone: toE164(r.phone),
            relationship: r.relationship as Exclude<typeof r.relationship, ''>,
          }),
        ),
      ),
    ]);
    const fallo = (rs: PromiseSettledResult<unknown>[]) => rs.some((x) => x.status === 'rejected');
    const faltan = [
      fallo(tels) ? 'los teléfonos' : null,
      fallo(correo) ? 'el email' : null,
      fallo(referencias) ? 'las referencias' : null,
    ].filter((x): x is string => !!x);

    if (faltan.length) toast.warning(`Cliente creado, pero no se guardaron ${listaNi(faltan)}`);
    else toast.success('Cliente creado');
    router.push(`/customers/${customerId}`);
  };

  const stepProps = { draft, set, errors, locked, disabled: saving };

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[960px] min-w-0">
        <Link
          href="/customers"
          className="inline-flex items-center gap-1.5 text-[12px] text-sage-600 hover:text-forest-900 transition-colors mb-4"
        >
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          Clientes
        </Link>
        <PageHeader eyebrow="Operación · Registro de cliente" title="Nuevo cliente" />

        <div className="py-8 flex justify-center">
          <div className="min-w-0 max-w-full">
            <Stepper steps={STEPS} current={step} onStep={goTo} label="Pasos del registro" />
          </div>
        </div>

        {banner ? (
          <div role="alert" className="rounded border border-flame-500/30 bg-flame-100 p-4 mb-8 flex items-start gap-2 text-[12px] text-forest-900">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 mt-0.5 shrink-0 text-flame-600" />
            <div className="min-w-0 break-words">
              <strong className="font-display font-semibold">No se pudo crear el cliente.</strong> <span>{banner.porCampo ? `Revise: ${banner.text}` : banner.text}</span>
            </div>
          </div>
        ) : null}

        {step === 0 ? (
          <Identidad
            {...stepProps}
            lookup={lookup}
            padron={padron}
            guarantor={guarantor}
            onSearch={() => {
              const e = validateStep(0, draft);
              setClientErrors(e);
              if (!e.id_number) void runLookup(cleanId);
            }}
            onNext={next}
          />
        ) : null}
        {step === 1 ? <Personales {...stepProps} onBack={back} onNext={next} /> : null}
        {step === 2 ? <Laboral {...stepProps} onBack={back} onNext={next} /> : null}
        {step === 3 ? <Referencias {...stepProps} onBack={back} onNext={next} /> : null}
        {step === 4 ? <Confirmar draft={draft} saving={saving} onEdit={goTo} onBack={back} onCreate={crear} /> : null}
      </div>
    </main>
  );
}

function omit<T extends Record<string, unknown>>(obj: T, ...keys: string[]): T {
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
}
