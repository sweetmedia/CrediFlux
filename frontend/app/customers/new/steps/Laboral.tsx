import { useConfig } from '@/lib/contexts/ConfigContext';
import { simboloMoneda } from '@/lib/utils/currency';
import { EMPLOYMENT_OPTIONS, HOUSING_OPTIONS } from '../schema';
import { Divider, Field, Prefixed, StepActions, StepHeading, fieldA11y, type StepProps } from './ui';

interface LaboralProps extends StepProps {
  onBack: () => void;
  onNext: () => void;
}

type Key = 'occupation' | 'employer_name' | 'work_phone' | 'employment_start_date' | 'supervisor_name' | 'supervisor_phone';

export function Laboral({ draft, set, errors, disabled, onBack, onNext }: LaboralProps) {
  const moneda = useConfig().config.currency;
  const text = (key: Key, label: string, opts: { placeholder?: string; type?: string; mono?: boolean; prefix?: string; hint?: string } = {}) => {
    const input = (
      <input
        {...fieldA11y(key, errors[key], opts.hint)}
        type={opts.type ?? 'text'}
        inputMode={opts.type === 'tel' ? 'tel' : undefined}
        className={`cf-input${opts.mono ? ' cf-input--mono' : ''}`}
        placeholder={opts.placeholder}
        value={draft[key]}
        disabled={disabled}
        onChange={(e) => set(key, e.target.value)}
      />
    );
    return (
      <Field id={key} label={label} error={errors[key]} hint={opts.hint}>
        {opts.prefix ? <Prefixed prefix={opts.prefix}>{input}</Prefixed> : input}
      </Field>
    );
  };

  return (
    <section>
      <StepHeading title="Información laboral y financiera">
        <p className="text-[12px] text-sage-600">Datos del empleo actual y situación financiera del cliente. Todo este paso es opcional.</p>
      </StepHeading>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-10 gap-y-6">
        {text('occupation', 'Ocupación', { placeholder: 'Ej: Contadora' })}
        {text('employer_name', 'Empleador / Empresa', { placeholder: 'Ej: Grupo Ramos' })}
        <Field id="employment_status" label="Situación laboral" error={errors.employment_status}>
          <select
            {...fieldA11y('employment_status', errors.employment_status)}
            className="cf-select-line"
            value={draft.employment_status}
            disabled={disabled}
            onChange={(e) => set('employment_status', e.target.value)}
          >
            <option value="">Seleccionar…</option>
            {EMPLOYMENT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
        <Field id="monthly_income" label="Ingresos mensuales" error={errors.monthly_income}>
          <Prefixed prefix={simboloMoneda(moneda)}>
            <input
              {...fieldA11y('monthly_income', errors.monthly_income)}
              inputMode="decimal"
              className="cf-input cf-input--mono"
              placeholder="0.00"
              value={draft.monthly_income}
              disabled={disabled}
              onChange={(e) => set('monthly_income', e.target.value)}
            />
          </Prefixed>
        </Field>
        {text('work_phone', 'Teléfono de trabajo', { type: 'tel', mono: true, prefix: '+1', placeholder: '809-000-0000' })}
        {text('employment_start_date', 'Fecha de ingreso al empleo', { type: 'date', mono: true, hint: 'Para evaluar la estabilidad laboral.' })}
        <Field id="housing_type" label="Tipo de vivienda" error={errors.housing_type}>
          <select
            {...fieldA11y('housing_type', errors.housing_type)}
            className="cf-select-line"
            value={draft.housing_type}
            disabled={disabled}
            onChange={(e) => set('housing_type', e.target.value)}
          >
            <option value="">Seleccionar…</option>
            {HOUSING_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
      </div>

      <div className="mt-10">
        <Divider label="Supervisor inmediato" />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-10 gap-y-6">
          {text('supervisor_name', 'Nombre del supervisor', { placeholder: 'Nombre completo del supervisor' })}
          {text('supervisor_phone', 'Teléfono del supervisor', { type: 'tel', mono: true, prefix: '+1', placeholder: '809-000-0000' })}
        </div>
      </div>

      <StepActions onBack={onBack} nextLabel="Continuar" onNext={onNext} nextDisabled={disabled} />
    </section>
  );
}
