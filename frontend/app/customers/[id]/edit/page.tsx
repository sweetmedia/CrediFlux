import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { AlertTriangle, ArrowLeft, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useParams, useRouter } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { DataTable } from '@/components/ui/data-table';
import { customersAPI } from '@/lib/api/customers';
import { cedulaAPI } from '@/lib/api/cedula';
import { apiFieldErrors } from '@/lib/api/errors';
import { formatDisplayIDNumber } from '@/lib/utils/id-formatter';
import { simboloMoneda } from '@/lib/utils/currency';
import { useConfig } from '@/lib/contexts/ConfigContext';
import type { Customer } from '@/types';
import {
  CUSTOMER_LABELS,
  EMPLOYMENT_OPTIONS,
  GENDER_OPTIONS,
  HOUSING_OPTIONS,
  ID_TYPE_OPTIONS,
  MARITAL_OPTIONS,
  PROVINCIAS_RD,
} from '../../new/schema';
import { Field, Prefixed, fieldA11y } from '../../new/steps/ui';
import { fecha, iniciales } from '../../format';
import {
  EDIT_LABELS,
  COUNTRY_OPTIONS,
  SECTIONS,
  buildPatch,
  changedFields,
  compareWithPadron,
  formFromCustomer,
  previousText,
  validateEdit,
  type EditField,
  type EditForm,
  type PadronRow,
} from './form';

type PadronState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'notfound'; at: Date }
  | { status: 'found'; at: Date; data: Parameters<typeof compareWithPadron>[1] };

function Section({ id, n, title, desc, children, last }: { id: string; n: string; title: string; desc?: string; children: ReactNode; last?: boolean }) {
  return (
    <section id={id} className="cf-sec scroll-mt-20" style={last ? { borderBottom: 0 } : undefined} aria-labelledby={`${id}-t`}>
      <div className="cf-sec__head">
        <div className="cf-sec__eyebrow">{n}</div>
        <h2 id={`${id}-t`} className="cf-sec__title">
          {title}
        </h2>
        {desc ? <p className="cf-sec__desc">{desc}</p> : null}
      </div>
      {children}
    </section>
  );
}

export default function EditCustomerPage() {
  const router = useRouter();
  const params = useParams();
  const id = params.id as string;

  const monedaDefecto = useConfig().config.currency;
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [original, setOriginal] = useState<EditForm | null>(null);
  const [form, setForm] = useState<EditForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Partial<Record<EditField, string>>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [padron, setPadron] = useState<PadronState>({ status: 'idle' });

  useEffect(() => {
    let vivo = true;
    customersAPI
      .getCustomer(id)
      .then((c) => {
        if (!vivo) return;
        const f = formFromCustomer(c);
        setCustomer(c);
        setOriginal(f);
        setForm(f);
      })
      .catch((err) => vivo && setLoadError(apiFieldErrors(err, {}).summary ?? 'No se pudo cargar el cliente.'));
    return () => {
      vivo = false;
    };
  }, [id]);

  const changed = useMemo(() => (original && form ? changedFields(original, form) : []), [original, form]);
  const changedSet = useMemo(() => new Set<EditField>(changed), [changed]);

  const set = (f: EditField, v: string) => {
    setForm((prev) => (prev ? { ...prev, [f]: v } : prev));
    setErrors((e) => {
      if (!(f in e)) return e;
      const n = { ...e };
      delete n[f];
      return n;
    });
  };

  const consultarPadron = async () => {
    if (!customer) return;
    setPadron({ status: 'loading' });
    try {
      const p = await cedulaAPI.validate(customer.id_number);
      setPadron(p.found ? { status: 'found', at: new Date(), data: p } : { status: 'notfound', at: new Date() });
    } catch {
      setPadron({ status: 'error' });
    }
  };

  const guardar = async () => {
    if (!form || !original || !changed.length) return;
    const e = validateEdit(form);
    setErrors(e);
    if (Object.keys(e).length) {
      setBanner('Revise los datos marcados.');
      const first = Object.keys(e)[0];
      requestAnimationFrame(() => document.getElementById(first)?.focus());
      return;
    }
    setSaving(true);
    setBanner(null);
    try {
      await customersAPI.patchCustomer(id, buildPatch(original, form));
      toast.success('Cliente actualizado');
      router.push(`/customers/${id}`);
    } catch (err) {
      const r = apiFieldErrors(err, CUSTOMER_LABELS);
      const porCampo: Partial<Record<EditField, string>> = {};
      for (const [k, msg] of Object.entries(r.fields)) {
        if (k in EDIT_LABELS) porCampo[k as EditField] = msg;
      }
      setErrors(porCampo);
      setBanner(r.summary);
      setSaving(false);
    }
  };

  if (loadError) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <div role="alert" className="cf-empty">
          <p className="cf-empty__title">No se pudo abrir el cliente</p>
          <p className="cf-empty__text">{loadError}</p>
          <div className="cf-empty__actions">
            <Link href="/customers" className="cf-btn cf-btn--secondary">
              Volver a clientes
            </Link>
          </div>
        </div>
      </main>
    );
  }
  if (!customer || !form || !original) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8" aria-busy="true">
        <p className="py-16 text-center text-[13px] text-sage-600">Cargando cliente…</p>
      </main>
    );
  }

  const nombre = customer.full_name || `${customer.first_name} ${customer.last_name}`.trim();
  const idLabel = ID_TYPE_OPTIONS.find((o) => o.value === customer.id_type)?.label ?? 'Documento';
  const esCedula = customer.id_type === 'cedula';
  // El ingreso se edita en la moneda en que quedó guardado; el PATCH no la cambia.
  const monedaIngreso = customer.monthly_income_currency ?? monedaDefecto;

  /** Props comunes de un campo: error, marca de cambio y «Antes: …». */
  const meta = (f: EditField) => ({
    id: f,
    label: EDIT_LABELS[f],
    error: errors[f],
    hint: changedSet.has(f) ? `Antes: ${previousText(f, original[f], monedaIngreso)}` : undefined,
    className: changedSet.has(f) ? 'cf-changed' : undefined,
  });

  const text = (f: EditField, opts: { type?: string; mono?: boolean; placeholder?: string; className?: string; autoComplete?: string } = {}) => {
    const m = meta(f);
    return (
      <Field {...m} className={[m.className, opts.className].filter(Boolean).join(' ')}>
        <input
          {...fieldA11y(f, m.error, m.hint)}
          type={opts.type ?? 'text'}
          className={`cf-input${opts.mono ? ' cf-input--mono' : ''}`}
          placeholder={opts.placeholder}
          autoComplete={opts.autoComplete}
          value={form[f]}
          disabled={saving}
          onChange={(e) => set(f, e.target.value)}
        />
      </Field>
    );
  };

  const phone = (f: EditField, placeholder: string) => {
    const m = meta(f);
    return (
      <Field {...m}>
        <Prefixed prefix="+1">
          <input
            {...fieldA11y(f, m.error, m.hint)}
            type="tel"
            inputMode="tel"
            className="cf-input cf-input--mono"
            placeholder={placeholder}
            value={form[f]}
            disabled={saving}
            onChange={(e) => set(f, e.target.value)}
          />
        </Prefixed>
      </Field>
    );
  };

  const select = (f: EditField, options: readonly { value: string; label: string }[]) => {
    const m = meta(f);
    return (
      <Field {...m}>
        <select {...fieldA11y(f, m.error, m.hint)} className="cf-select-line" value={form[f]} disabled={saving} onChange={(e) => set(f, e.target.value)}>
          <option value="">Seleccionar…</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
    );
  };

  const padronRows = padron.status === 'found' ? compareWithPadron(form, padron.data) : [];
  const padronColumns: ColumnDef<PadronRow, any>[] = [
    { id: 'dato', header: 'Dato', accessorKey: 'label' },
    { id: 'nuestro', header: 'En CrediFlux', accessorFn: (r) => r.ours || '—' },
    { id: 'padron', header: 'En el padrón', accessorKey: 'padron' },
    {
      id: 'estado',
      header: 'Estado',
      accessorFn: (r) => (r.matches ? 'Coincide' : 'Difiere'),
      cell: ({ row }) =>
        row.original.matches ? (
          <span className="cf-badge cf-badge--activo">Coincide</span>
        ) : (
          <span className="inline-flex flex-wrap items-center gap-2">
            <span className="cf-badge cf-badge--vencido">Difiere</span>
            <button
              type="button"
              className="cf-link-btn"
              onClick={() => setForm((prev) => (prev ? { ...prev, ...row.original.apply } : prev))}
            >
              Usar el del padrón
            </button>
          </span>
        ),
    },
  ];

  const resumen = changed.map((f) => EDIT_LABELS[f].toLowerCase());

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 pt-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0 pb-16">
        <Link href={`/customers/${id}`} className="inline-flex items-center gap-1.5 text-[12px] text-sage-600 hover:text-forest-900 transition-colors mb-5">
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          {nombre}
        </Link>

        <header className="cf-page-header">
          <div className="flex items-start gap-5 min-w-0">
            <span className="cf-avatar cf-avatar--lg cf-avatar--sage" aria-hidden="true">
              {iniciales(nombre)}
            </span>
            <div className="min-w-0">
              <div className="cf-page-header__eyebrow">
                {customer.customer_id} — cliente desde {fecha(customer.created_at)}
              </div>
              <h1 className="cf-page-header__title">Editar cliente</h1>
              <p className="cf-page-header__desc">
                {nombre} · <span className="cf-mono">{formatDisplayIDNumber(customer.id_number, customer.id_type)}</span>. Cada cambio queda en la
                bitácora con el valor anterior.
              </p>
            </div>
          </div>
          <div className="cf-page-header__actions">
            <Link href={`/customers/${id}`} className="cf-btn cf-btn--secondary">
              Cancelar
            </Link>
            <button type="button" className="cf-btn cf-btn--primary" disabled={!changed.length || saving} onClick={() => void guardar()}>
              {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
              Guardar cambios
            </button>
          </div>
        </header>

        {banner ? (
          <div role="alert" className="cf-alert-flame mb-6">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 mt-0.5 shrink-0" />
            <div className="min-w-0 break-words">
              <strong className="font-display font-semibold">No se guardaron los cambios.</strong> {banner}
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-12 gap-x-12">
          <nav className="col-span-12 lg:col-span-3 hidden lg:block" aria-label="Secciones">
            <ol className="sticky top-20 space-y-1 text-[13px]">
              {SECTIONS.map((s) => {
                const conCambios = (s.fields as readonly EditField[]).some((f) => changedSet.has(f));
                return (
                  <li key={s.id}>
                    <a href={`#${s.id}`} className="cf-sec-nav">
                      <span>{s.label}</span>
                      {conCambios ? <span className="cf-sec-nav__dot" aria-label="con cambios" /> : null}
                    </a>
                  </li>
                );
              })}
            </ol>
          </nav>

          <div className="col-span-12 lg:col-span-9 min-w-0">
            <Section
              id="ce-id"
              n="01"
              title="Identidad y JCE"
              desc={`La ${idLabel.toLowerCase()} identifica al cliente y no se edita aquí.${esCedula ? ' Puede volver a consultarla en el padrón para comparar los datos.' : ''}`}
            >
              <div className="cf-edit-grid">
                <div className="cf-field">
                  <span className="cf-label">Tipo de documento</span>
                  <span className="cf-input cf-input--readonly">{idLabel}</span>
                </div>
                <div className="cf-field">
                  <span className="cf-label">Número</span>
                  <span className="cf-input cf-input--readonly cf-mono">{formatDisplayIDNumber(customer.id_number, customer.id_type)}</span>
                </div>
                {text('id_expiry_date', { type: 'date', mono: true })}
              </div>

              {esCedula ? (
                <div className="cf-padron">
                  <div className="cf-padron__head">
                    <span className="cf-padron__status">
                      <span className={`cf-padron__dot${padron.status === 'error' ? ' cf-padron__dot--off' : ''}`} aria-hidden="true" />
                      {padron.status === 'found' || padron.status === 'notfound'
                        ? `Padrón JCE · consultado ${fecha(padron.at.toISOString())} ${padron.at.toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit', hour12: false })}`
                        : padron.status === 'error'
                          ? 'Padrón JCE · no respondió'
                          : 'Padrón JCE'}
                    </span>
                    <button type="button" className="cf-link-btn" disabled={padron.status === 'loading'} onClick={() => void consultarPadron()}>
                      {padron.status === 'loading' ? 'Consultando…' : padron.status === 'idle' ? 'Consultar el padrón' : 'Consultar de nuevo'}
                    </button>
                  </div>
                  {padron.status === 'found' ? (
                    padronRows.length ? (
                      <div className="cf-table-scroll">
                        <DataTable className="cf-table--dense" columns={padronColumns} data={padronRows} />
                      </div>
                    ) : (
                      <p className="px-5 py-4 text-[12px] text-sage-600">El padrón no trae datos para comparar.</p>
                    )
                  ) : padron.status === 'notfound' ? (
                    <p className="px-5 py-4 text-[12px] text-sage-600">La cédula no aparece en el padrón.</p>
                  ) : padron.status === 'error' ? (
                    <p className="px-5 py-4 text-[12px] text-sage-600">No se pudo consultar el padrón. Intente de nuevo en un momento.</p>
                  ) : (
                    <p className="px-5 py-4 text-[12px] text-sage-600">Compare nombre, apellidos, nacimiento y sexo con lo que dice la JCE.</p>
                  )}
                </div>
              ) : null}
            </Section>

            <Section id="ce-per" n="02" title="Datos personales">
              <div className="cf-edit-grid">
                {text('first_name', { autoComplete: 'given-name' })}
                {text('middle_name')}
                {text('last_name', { autoComplete: 'family-name' })}
                {text('nickname', { placeholder: 'Ej: Anita, Doña Ana…' })}
                {text('date_of_birth', { type: 'date', mono: true })}
                {select('gender', GENDER_OPTIONS)}
                {select('marital_status', MARITAL_OPTIONS)}
                {text('birth_place')}
              </div>
            </Section>

            <Section id="ce-con" n="03" title="Contacto">
              <div className="cf-edit-grid">
                {phone('phone', '809-000-0000')}
                {phone('alternate_phone', '829-000-0000')}
                {text('email', { type: 'email', placeholder: 'correo@ejemplo.com', autoComplete: 'email' })}
              </div>
            </Section>

            <Section id="ce-dir" n="04" title="Dirección">
              <div className="cf-edit-grid">
                {text('address_line1', { className: 'cf-edit-grid__wide', placeholder: 'Calle, número, referencia…' })}
                {text('address_line2', { placeholder: 'Apartamento, edificio…' })}
                {text('sector')}
                {text('city')}
                {text('municipality')}
                {select('state', PROVINCIAS_RD.map((p) => ({ value: p, label: p })))}
                {text('postal_code', { mono: true })}
                {select(
                  'country',
                  COUNTRY_OPTIONS.some((o) => o.value === original.country) || !original.country
                    ? COUNTRY_OPTIONS
                    : [...COUNTRY_OPTIONS, { value: original.country, label: original.country }],
                )}
              </div>
            </Section>

            <Section
              id="ce-lab"
              n="05"
              title="Laboral y supervisor"
              desc="El supervisor inmediato es una referencia para cobranza: a quién llamar en el trabajo si el cliente no aparece."
            >
              <div className="cf-edit-grid">
                {select('employment_status', EMPLOYMENT_OPTIONS)}
                {text('employer_name')}
                {text('occupation')}
                {text('employment_start_date', { type: 'date', mono: true })}
                <Field {...meta('monthly_income')}>
                  <Prefixed prefix={simboloMoneda(monedaIngreso)}>
                    <input
                      {...fieldA11y('monthly_income', errors.monthly_income, meta('monthly_income').hint)}
                      inputMode="decimal"
                      className="cf-input cf-input--mono"
                      placeholder="0.00"
                      value={form.monthly_income}
                      disabled={saving}
                      onChange={(e) => set('monthly_income', e.target.value)}
                    />
                  </Prefixed>
                </Field>
                {select('housing_type', HOUSING_OPTIONS)}
                {text('supervisor_name')}
                {phone('supervisor_phone', '809-000-0000')}
              </div>
            </Section>

            <Section id="ce-not" n="06" title="Notas" last>
              <Field {...meta('notes')}>
                <textarea
                  {...fieldA11y('notes', errors.notes, meta('notes').hint)}
                  className="cf-input"
                  rows={3}
                  value={form.notes}
                  disabled={saving}
                  onChange={(e) => set('notes', e.target.value)}
                />
              </Field>
            </Section>
          </div>
        </div>
      </div>

      {changed.length ? (
        <div className="cf-save-bar cf-edit-savebar" role="region" aria-label="Cambios sin guardar">
          <span className="cf-save-bar__status">
            <span className="h-2 w-2 shrink-0 rounded-full bg-sun-500" aria-hidden="true" />
            <span className="truncate">
              {changed.length} {changed.length === 1 ? 'cambio sin guardar' : 'cambios sin guardar'} · {resumen.join(', ')}
            </span>
          </span>
          <span className="cf-save-bar__actions">
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={saving} onClick={() => { setForm(original); setErrors({}); setBanner(null); }}>
              Descartar
            </button>
            <button type="button" className="cf-btn cf-btn--sun cf-btn--sm" disabled={saving} onClick={() => void guardar()}>
              Guardar cambios
            </button>
          </span>
        </div>
      ) : null}
    </main>
  );
}
