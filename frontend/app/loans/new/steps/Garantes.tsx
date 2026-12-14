import { useEffect, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { cedulaAPI } from '@/lib/api/cedula';
import { customersAPI } from '@/lib/api/customers';
import { formatCedula } from '@/lib/utils/id-formatter';
import { formatMoney } from '@/lib/utils/currency';
import { parseMoney } from '@/app/customers/new/schema';
import {
  GUARANTOR_RELATIONSHIPS,
  MAX_GUARANTORS,
  emptyGuarantor,
  simboloPorDefecto,
  validateGuarantor,
  type GuarantorDraft,
} from '../schema';
import { Field, GroupError, Prefixed, SecHead, fieldA11y, iniciales, type LoanStepProps } from './ui';

const LOAN_STATUS: Record<string, string> = {
  pending: 'pendiente',
  approved: 'aprobado',
  active: 'al día',
  defaulted: 'en mora',
  paid: 'saldado',
  written_off: 'castigado',
  rejected: 'rechazado',
};

type Lookup = 'idle' | 'loading' | 'found' | 'notfound' | 'error';

interface Props extends LoanStepProps {
  form: GuarantorDraft;
  updateForm: (fn: (g: GuarantorDraft) => GuarantorDraft) => void;
}

const relLabel = (v: string) => GUARANTOR_RELATIONSHIPS.find((r) => r.value === v)?.label.toLowerCase() ?? '';

export function Garantes({ draft, set, errors, policy, disabled, form, updateForm }: Props) {
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [lookup, setLookup] = useState<Lookup>('idle');
  const seq = useRef(0);
  const lista = draft.guarantors;
  const digits = form.id_number.replace(/\D/g, '');

  const patch = (p: Partial<GuarantorDraft>) => {
    updateForm((cur) => ({ ...cur, ...p }));
    setFormErrors((e) => {
      const keys = Object.keys(p).map((k) => `g-${k}`);
      if (!keys.some((k) => k in e)) return e;
      const out = { ...e };
      keys.forEach((k) => delete out[k]);
      return out;
    });
  };

  // Cédula completa → padrón JCE y «ya es garante de».
  useEffect(() => {
    const mine = ++seq.current;
    if (form.id_type !== 'cedula' || digits.length !== 11) {
      setLookup('idle');
      return;
    }
    setLookup('loading');
    Promise.allSettled([cedulaAPI.validate(digits), customersAPI.guarantorCheck(digits)]).then(([padron, check]) => {
      if (mine !== seq.current) return;
      const ya =
        check.status === 'fulfilled'
          ? check.value.guarantor_of.map(
              (g) => `${g.customer_name}${g.loan_number ? ` · ${g.loan_number}` : ''}${g.status ? ` · ${LOAN_STATUS[g.status] ?? g.status}` : ''}`,
            )
          : [];
      if (padron.status === 'rejected') {
        updateForm((cur) => ({ ...cur, ya_garante: ya }));
        setLookup('error');
        return;
      }
      const p = padron.value;
      if (!p.found) {
        updateForm((cur) => ({ ...cur, ya_garante: ya, padron: false }));
        setLookup('notfound');
        return;
      }
      const nombres = (p.nombres || [p.first_name, p.middle_name].filter(Boolean).join(' ')).trim();
      const apellidos = [p.apellido1, p.apellido2].filter(Boolean).join(' ').trim() || (p.last_name ?? '').trim();
      updateForm((cur) => ({
        ...cur,
        first_name: nombres || cur.first_name,
        last_name: apellidos || cur.last_name,
        date_of_birth: p.fecha_nacimiento ? p.fecha_nacimiento.slice(0, 10) : cur.date_of_birth,
        padron: !!(nombres && apellidos),
        ya_garante: ya,
      }));
      setLookup('found');
    });
    // Sólo cuando cambia el documento.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [digits, form.id_type]);

  const agregar = () => {
    const e = validateGuarantor(form);
    setFormErrors(e);
    if (Object.keys(e).length) {
      requestAnimationFrame(() => document.getElementById(Object.keys(e)[0])?.focus());
      return;
    }
    set('guarantors', [...lista, form]);
    updateForm(() => emptyGuarantor());
    setLookup('idle');
  };

  const err = (k: string) => formErrors[`g-${k}`];
  const locked = form.padron;
  const lleno = lista.length >= MAX_GUARANTORS;

  return (
    <div>
      <SecHead
        n={5}
        optional
        title="Garantes"
        desc="Fiadores solidarios. Con la cédula buscamos sus datos en el padrón y avisamos si ya garantizan a otro cliente."
      />

      <div className="rail-h">
        <span>Garantes agregados · {lista.length}</span>
      </div>
      {lista.length === 0 ? <p className="py-4 text-[12px] text-sage-600">Ninguno todavía.</p> : null}
      {lista.map((g, i) => (
        <div key={`${g.id_number}-${i}`} className="flex flex-wrap items-center gap-4 py-4 border-b border-forest-900/[0.06]">
          <span className="cf-avatar cf-avatar--md cf-avatar--forest">{iniciales(`${g.first_name} ${g.last_name}`)}</span>
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-medium break-words">
              {g.first_name} {g.last_name} <span className="text-sage-600 font-normal">· {relLabel(g.relationship)}</span>
            </div>
            <div className="font-mono text-[11px] text-sage-600 break-words">
              {[g.id_type === 'cedula' ? formatCedula(g.id_number) : g.id_number, g.phone, g.monthly_income ? `ingreso ${formatMoney(parseMoney(g.monthly_income) ?? 0, `${simboloPorDefecto(policy)} `, 0)}` : null]
                .filter(Boolean)
                .join(' · ')}
            </div>
            {g.ya_garante.length ? <div className="text-[11px] text-flame-700">Ya es garante de {g.ya_garante.join('; ')}</div> : null}
          </div>
          {g.padron ? <span className="cf-badge cf-badge--activo">Validado JCE</span> : null}
          <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={disabled} onClick={() => set('guarantors', lista.filter((_, k) => k !== i))}>
            Quitar
          </button>
        </div>
      ))}

      {lleno ? (
        <p className="mt-6 text-[12px] text-sage-600">Máximo {MAX_GUARANTORS} garantes por préstamo.</p>
      ) : (
        <div className="mt-8">
          <div className="rail-h">
            <span>Agregar garante</span>
          </div>
          <div className="grid sm:grid-cols-3 gap-x-8 gap-y-6 mt-5">
            <Field id="g-id_type" label="Documento">
              <select
                {...fieldA11y('g-id_type')}
                className="cf-select-line"
                value={form.id_type}
                disabled={disabled}
                onChange={(e) => patch({ id_type: e.target.value as GuarantorDraft['id_type'], padron: false })}
              >
                <option value="cedula">Cédula</option>
                <option value="passport">Pasaporte</option>
              </select>
            </Field>
            <Field
              id="g-id_number"
              label={form.id_type === 'cedula' ? 'Cédula' : 'Pasaporte'}
              error={err('id_number')}
              hint={
                lookup === 'loading'
                  ? 'Buscando en el padrón JCE…'
                  : lookup === 'found'
                    ? 'Encontrada en el padrón JCE'
                    : lookup === 'notfound'
                      ? 'No está en el padrón; escribe los datos a mano.'
                      : lookup === 'error'
                        ? 'No se pudo consultar el padrón; escribe los datos a mano.'
                        : undefined
              }
            >
              <input
                {...fieldA11y('g-id_number', err('id_number'), lookup !== 'idle' ? 'hint' : undefined)}
                className="cf-input cf-input--mono"
                autoComplete="off"
                placeholder={form.id_type === 'cedula' ? '000-0000000-0' : ''}
                value={form.id_type === 'cedula' ? formatCedula(form.id_number) : form.id_number}
                disabled={disabled}
                onChange={(e) =>
                  patch({
                    id_number: form.id_type === 'cedula' ? e.target.value.replace(/\D/g, '').slice(0, 11) : e.target.value,
                    ...(form.padron ? { padron: false, first_name: '', last_name: '', date_of_birth: '' } : {}),
                    ya_garante: [],
                  })
                }
              />
            </Field>
            <Field id="g-relationship" label="Relación" error={err('relationship')}>
              <select
                {...fieldA11y('g-relationship', err('relationship'))}
                className="cf-select-line"
                value={form.relationship}
                disabled={disabled}
                onChange={(e) => patch({ relationship: e.target.value as GuarantorDraft['relationship'] })}
              >
                <option value="">Elige la relación</option>
                {GUARANTOR_RELATIONSHIPS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field id="g-first_name" label="Nombre" error={err('first_name')} locked={locked}>
              <input
                {...fieldA11y('g-first_name', err('first_name'))}
                className={`cf-input${locked ? ' cf-input--readonly' : ''}`}
                readOnly={locked}
                value={form.first_name}
                disabled={disabled}
                onChange={(e) => patch({ first_name: e.target.value })}
              />
            </Field>
            <Field id="g-last_name" label="Apellidos" error={err('last_name')} locked={locked}>
              <input
                {...fieldA11y('g-last_name', err('last_name'))}
                className={`cf-input${locked ? ' cf-input--readonly' : ''}`}
                readOnly={locked}
                value={form.last_name}
                disabled={disabled}
                onChange={(e) => patch({ last_name: e.target.value })}
              />
            </Field>
            <Field id="g-phone" label="Teléfono" error={err('phone')}>
              <input
                {...fieldA11y('g-phone', err('phone'))}
                className="cf-input cf-input--mono"
                inputMode="tel"
                placeholder="ej: 809-555-0000"
                value={form.phone}
                disabled={disabled}
                onChange={(e) => patch({ phone: e.target.value })}
              />
            </Field>
            <Field id="g-address" label="Dirección" error={err('address')} className="sm:col-span-3">
              <input
                {...fieldA11y('g-address', err('address'))}
                className="cf-input"
                placeholder="Calle, número, sector y ciudad"
                value={form.address}
                disabled={disabled}
                onChange={(e) => patch({ address: e.target.value })}
              />
            </Field>
            <Field id="g-employer_name" label="Empresa / empleador">
              <input
                {...fieldA11y('g-employer_name')}
                className="cf-input"
                placeholder="Nombre de la empresa"
                value={form.employer_name}
                disabled={disabled}
                onChange={(e) => patch({ employer_name: e.target.value })}
              />
            </Field>
            <Field id="g-occupation" label="Ocupación">
              <input
                {...fieldA11y('g-occupation')}
                className="cf-input"
                placeholder="ej: Contadora"
                value={form.occupation}
                disabled={disabled}
                onChange={(e) => patch({ occupation: e.target.value })}
              />
            </Field>
            <Field id="g-monthly_income" label="Ingreso mensual" error={err('monthly_income')}>
              <Prefixed prefix={simboloPorDefecto(policy)}>
                <input
                  {...fieldA11y('g-monthly_income', err('monthly_income'))}
                  className="cf-input cf-input--mono"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={form.monthly_income}
                  disabled={disabled}
                  onChange={(e) => patch({ monthly_income: e.target.value })}
                />
              </Prefixed>
            </Field>
          </div>

          {form.ya_garante.length ? (
            <div className="record mt-6" role="status">
              <dl>
                {form.ya_garante.map((g) => (
                  <div key={g} className="record-row">
                    <dt className="flex items-center gap-2">
                      <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5" />
                      Ya es garante
                    </dt>
                    <dd>de {g}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}

          <button type="button" className="cf-btn cf-btn--secondary mt-6" disabled={disabled} onClick={agregar}>
            Agregar garante
          </button>
          <GroupError id="guarantor-form" error={errors['guarantor-form']} />
        </div>
      )}
    </div>
  );
}
