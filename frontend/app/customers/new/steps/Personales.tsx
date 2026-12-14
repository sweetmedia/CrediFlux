import { Lock } from 'lucide-react';
import { formatIDNumber } from '@/lib/utils/id-formatter';
import { GENDER_OPTIONS, ID_TYPE_OPTIONS, MARITAL_OPTIONS, PROVINCIAS_RD, labelOf, type CustomerDraft } from '../schema';
import { Field, Prefixed, StepActions, StepHeading, fieldA11y, type StepProps } from './ui';

interface PersonalesProps extends StepProps {
  onBack: () => void;
  onNext: () => void;
}

type TextKey = {
  [K in keyof CustomerDraft]: CustomerDraft[K] extends string ? K : never;
}[keyof CustomerDraft];

export function Personales({ draft, set, errors, locked, disabled, onBack, onNext }: PersonalesProps) {
  const anyLocked = locked.size > 0;
  const idLabel = ID_TYPE_OPTIONS.find((o) => o.value === draft.id_type)?.label ?? 'Identificación';

  const text = (key: TextKey, label: string, opts: { placeholder?: string; mono?: boolean; type?: string; className?: string; autoComplete?: string } = {}) => {
    const isLocked = locked.has(key);
    return (
      <Field id={key} label={label} error={errors[key]} locked={isLocked} className={opts.className}>
        <input
          {...fieldA11y(key, errors[key])}
          type={opts.type ?? 'text'}
          className={`cf-input${opts.mono ? ' cf-input--mono' : ''}${isLocked ? ' cf-input--readonly' : ''}`}
          placeholder={opts.placeholder}
          autoComplete={opts.autoComplete}
          value={draft[key]}
          readOnly={isLocked}
          disabled={disabled}
          onChange={(e) => set(key, e.target.value)}
        />
      </Field>
    );
  };

  const phone = (key: 'phone' | 'alternate_phone', waKey: 'phone_whatsapp' | 'alternate_whatsapp', label: string, placeholder: string) => (
    <Field id={key} label={label} error={errors[key]}>
      <Prefixed prefix="+1">
        <input
          {...fieldA11y(key, errors[key])}
          type="tel"
          inputMode="tel"
          autoComplete={key === 'phone' ? 'tel-national' : 'off'}
          className="cf-input cf-input--mono"
          placeholder={placeholder}
          value={draft[key]}
          disabled={disabled}
          onChange={(e) => set(key, e.target.value)}
        />
      </Prefixed>
      <label className="cf-check-label mt-2 text-[12px] text-sage-700">
        <input
          type="checkbox"
          className="cf-checkbox"
          checked={draft[waKey]}
          disabled={disabled}
          onChange={(e) => set(waKey, e.target.checked)}
        />
        Tiene WhatsApp
      </label>
    </Field>
  );

  return (
    <section>
      <StepHeading title="Datos personales">
        {anyLocked ? (
          <>
            <p className="text-[12px] text-sage-600 mb-1 flex items-center gap-1.5">
              <Lock aria-hidden="true" className="h-3 w-3" />
              Los campos con candado fueron verificados en el Padrón JCE y no pueden ser modificados.
            </p>
            <p className="text-[11px] text-sage-500">Los demás campos deben completarse con información actual del cliente.</p>
          </>
        ) : (
          <p className="text-[12px] text-sage-600">Escriba los datos tal como aparecen en el documento del cliente.</p>
        )}
      </StepHeading>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-10 gap-y-6">
        {text('first_name', 'Nombres', { autoComplete: 'given-name' })}
        {text('apellido1', 'Primer apellido', { autoComplete: 'family-name' })}
        {text('apellido2', 'Segundo apellido')}
        <Field id="id_number_view" label={idLabel} locked>
          <input
            id="id_number_view"
            className="cf-input cf-input--mono cf-input--readonly"
            value={formatIDNumber(draft.id_number, draft.id_type)}
            readOnly
          />
        </Field>
        {text('date_of_birth', 'Fecha de nacimiento', { type: 'date', mono: true })}
        {locked.has('gender') ? (
          <Field id="gender" label="Sexo" locked error={errors.gender}>
            <input {...fieldA11y('gender', errors.gender)} className="cf-input cf-input--readonly" value={labelOf(GENDER_OPTIONS, draft.gender)} readOnly />
          </Field>
        ) : (
          <Field id="gender" label="Sexo" error={errors.gender}>
            <select {...fieldA11y('gender', errors.gender)} className="cf-select-line" value={draft.gender} disabled={disabled} onChange={(e) => set('gender', e.target.value)}>
              <option value="">Seleccionar…</option>
              {GENDER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Field>
        )}
        <Field id="marital_status" label="Estado civil" error={errors.marital_status}>
          <select {...fieldA11y('marital_status', errors.marital_status)} className="cf-select-line" value={draft.marital_status} disabled={disabled} onChange={(e) => set('marital_status', e.target.value)}>
            <option value="">Seleccionar…</option>
            {MARITAL_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
        {text('birth_place', 'Lugar de nacimiento', { placeholder: 'Ej: Santiago de los Caballeros' })}

        <div className="sm:col-span-2 h-px bg-forest-900/[0.06] my-2" />

        {text('nickname', 'Apodo / Sobrenombre', { placeholder: 'Ej: Anita, Doña Ana…' })}
        {phone('phone', 'phone_whatsapp', 'Teléfono', '809-000-0000')}
        {phone('alternate_phone', 'alternate_whatsapp', 'Celular', '829-000-0000')}
        {text('email', 'Email', { type: 'email', placeholder: 'correo@ejemplo.com', autoComplete: 'email' })}
        <Field id="address_line1" label="Dirección actual" error={errors.address_line1} className="sm:col-span-2">
          <textarea
            {...fieldA11y('address_line1', errors.address_line1)}
            className="cf-input"
            placeholder="Calle, número, referencia…"
            value={draft.address_line1}
            disabled={disabled}
            onChange={(e) => set('address_line1', e.target.value)}
          />
        </Field>
        {text('sector', 'Sector / Barrio', { placeholder: 'Ej: Los Jardines' })}
        {text('city', 'Ciudad', { placeholder: 'Ej: Santiago de los Caballeros' })}
        {text('municipality', 'Municipio')}
        <Field id="state" label="Provincia" error={errors.state}>
          <select {...fieldA11y('state', errors.state)} className="cf-select-line" value={draft.state} disabled={disabled} onChange={(e) => set('state', e.target.value)}>
            <option value="">Seleccionar…</option>
            {PROVINCIAS_RD.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </Field>
      </div>

      <StepActions onBack={onBack} nextLabel="Continuar" onNext={onNext} nextDisabled={disabled} />
    </section>
  );
}
