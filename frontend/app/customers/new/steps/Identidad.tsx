import { AlertTriangle, CheckCircle2, Info, Loader2, Search } from 'lucide-react';
import Link from '@/lib/navigation/link';
import type { CedulaLookupResult } from '@/lib/api/cedula';
import type { GuarantorCheckResult } from '@/lib/api/customers';
import { formatIDNumber } from '@/lib/utils/id-formatter';
import {
  GENDER_OPTIONS,
  ID_TYPE_OPTIONS,
  MARITAL_OPTIONS,
  fechaCorta,
  labelOf,
  type NewCustomerIdType,
} from '../schema';
import { Field, StepActions, StepHeading, fieldA11y, type StepProps } from './ui';

export type LookupStatus = 'idle' | 'loading' | 'found' | 'notfound' | 'error';

const LOAN_STATUS: Record<string, string> = {
  pending: 'Pendiente',
  approved: 'Aprobado',
  active: 'Activo',
  defaulted: 'En mora',
  paid: 'Pagado',
  written_off: 'Castigado',
  rejected: 'Rechazado',
};

function iniciales(nombre: string) {
  return nombre
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');
}

interface IdentidadProps extends StepProps {
  lookup: LookupStatus;
  padron: CedulaLookupResult | null;
  guarantor: GuarantorCheckResult | null;
  onSearch: () => void;
  onNext: () => void;
}

function Dato({ label, value, mono, wide }: { label: string; value?: string | null; mono?: boolean; wide?: boolean }) {
  return (
    <div className={`min-w-0 break-words${wide ? ' col-span-2' : ''}`}>
      <div className="cf-eyebrow mb-1 text-[9px]">{label}</div>
      <div className={mono ? 'font-mono text-[13px] tabular-nums text-forest-900' : 'font-display text-[14px] font-medium text-forest-900'}>
        {value || '—'}
      </div>
    </div>
  );
}

export function Identidad({ draft, set, errors, lookup, padron, guarantor, onSearch, onNext, disabled }: IdentidadProps) {
  const option = ID_TYPE_OPTIONS.find((o) => o.value === draft.id_type) ?? ID_TYPE_OPTIONS[0];
  const isCedula = draft.id_type === 'cedula';
  const found = lookup === 'found' && padron?.found;
  const apellidos = padron ? [padron.apellido1, padron.apellido2] : [];

  return (
    <section>
      <StepHeading title="Verificación de identidad">
        <p className="text-[12px] text-sage-600">
          {isCedula
            ? 'Ingrese la cédula del cliente para buscar en el Padrón JCE y completar sus datos.'
            : 'Con pasaporte o RNC no se consulta el padrón: los datos se escriben en el paso siguiente.'}
        </p>
      </StepHeading>
      <div className="grid grid-cols-1 sm:grid-cols-[180px_minmax(0,360px)_auto] items-end gap-x-6 gap-y-5 mb-6">
        <Field id="id_type" label="Tipo de identificación" error={errors.id_type}>
          <select
            {...fieldA11y('id_type', errors.id_type)}
            className="cf-select-line"
            value={draft.id_type}
            disabled={disabled}
            onChange={(e) => {
              const next = e.target.value as NewCustomerIdType;
              set('id_type', next);
              set('id_number', formatIDNumber(draft.id_number, next));
            }}
          >
            {ID_TYPE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </Field>
        <Field
          id="id_number"
          label={option.numberLabel}
          error={errors.id_number}
          hint={isCedula ? 'Formato: 001-1234567-8' : undefined}
        >
          <input
            {...fieldA11y('id_number', errors.id_number, isCedula ? 'hint' : undefined)}
            className="cf-input cf-input--mono"
            inputMode={draft.id_type === 'passport' ? 'text' : 'numeric'}
            autoComplete="off"
            placeholder={option.placeholder}
            value={draft.id_number}
            disabled={disabled}
            onChange={(e) => set('id_number', formatIDNumber(e.target.value, draft.id_type))}
          />
        </Field>
        {isCedula ? (
          <button
            type="button"
            className="cf-btn cf-btn--primary self-end"
            onClick={onSearch}
            disabled={disabled || lookup === 'loading'}
          >
            {lookup === 'loading' ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Search aria-hidden="true" />}
            Buscar en Padrón JCE
          </button>
        ) : null}
      </div>

      <div aria-live="polite">
        {lookup === 'loading' ? (
          <p className="cf-hint mb-6 flex items-center gap-2">
            <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> Buscando en el Padrón JCE…
          </p>
        ) : null}

        {found && padron ? (
          <>
            <div className="rounded border border-forest-500/20 bg-forest-50 p-5 mb-4">
              <div className="flex flex-wrap items-center gap-2 mb-5">
                <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-forest-500" />
                <span className="font-display text-[13px] font-semibold text-forest-700">Identidad verificada en Padrón JCE</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-8 gap-y-4">
                <Dato label="Nombres" value={padron.nombres || [padron.first_name, padron.middle_name].filter(Boolean).join(' ')} wide />
                <Dato label="Primer apellido" value={apellidos[0]} />
                <Dato label="Segundo apellido" value={apellidos[1]} />
                <Dato label="Cédula" value={formatIDNumber(padron.cedula || draft.id_number, 'cedula')} mono />
                <Dato label="Fecha de nacimiento" value={padron.fecha_nacimiento ? fechaCorta(padron.fecha_nacimiento) : null} mono />
                <Dato label="Sexo" value={padron.sexo ? labelOf(GENDER_OPTIONS, padron.sexo) : null} mono />
                <Dato label="Estado civil" value={padron.estado_civil ? labelOf(MARITAL_OPTIONS, padron.estado_civil) || padron.estado_civil : null} mono />
                <Dato label="Lugar de nacimiento" value={padron.lugar_nacimiento} wide />
              </div>
            </div>
            <p className="text-[11px] text-sage-600 mb-6 flex items-start gap-1.5">
              <Info aria-hidden="true" className="h-3.5 w-3.5 mt-0.5 shrink-0" />
              La información del padrón corresponde al momento de emisión de la cédula. Confirme con el cliente si los datos siguen vigentes.
            </p>
          </>
        ) : null}

        {lookup === 'notfound' ? (
          <p className="rounded border border-forest-900/10 p-4 mb-6 text-[12px] text-sage-700 flex items-start gap-2">
            <Info aria-hidden="true" className="h-4 w-4 mt-0.5 shrink-0" />
            No se encontró en el padrón. Puede continuar y escribir los datos a mano.
          </p>
        ) : null}
        {lookup === 'error' ? (
          <p className="rounded border border-flame-500/30 bg-flame-100 p-4 mb-6 text-[12px] text-forest-900 flex items-start gap-2">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 mt-0.5 shrink-0 text-flame-600" />
            No se pudo consultar el padrón. Puede intentarlo de nuevo o continuar y escribir los datos a mano.
          </p>
        ) : null}

        {guarantor?.is_customer && guarantor.customer_id ? (
          <div className="rounded border border-sun-500/30 bg-sun-100 p-4 mb-6 text-[12px] text-forest-900 flex flex-wrap items-center gap-2">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0 text-flame-600" />
            <span className="font-display font-semibold">Ya hay un cliente con esta identificación.</span>
            <Link href={`/customers/${guarantor.customer_id}`} className="underline">Ver cliente</Link>
          </div>
        ) : null}

        {guarantor && guarantor.guarantor_of.length > 0 ? (
          <div className="rounded border border-sun-500/30 bg-sun-100 p-4 mb-6">
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0 text-flame-600" />
              <span className="font-display text-[12px] font-semibold text-forest-900">
                {guarantor.guarantor_of.length === 1
                  ? 'Esta persona es garante de un cliente existente'
                  : `Esta persona es garante de ${guarantor.guarantor_of.length} préstamos de otros clientes`}
              </span>
            </div>
            <ul className="space-y-2 pl-[22px]">
              {guarantor.guarantor_of.map((g, i) => (
                <li key={`${g.loan_id ?? g.customer_id}-${i}`} className="flex items-center gap-3 min-w-0">
                  <span aria-hidden="true" className="cf-avatar cf-avatar--xs cf-avatar--sage">{iniciales(g.customer_name)}</span>
                  <span className="min-w-0">
                    <span className="text-[12px] font-medium text-forest-900">{g.customer_name}</span>
                    {g.loan_number ? (
                      <span className="ml-2 font-mono text-[10px] text-sage-600 tabular-nums">
                        {g.loan_number}
                        {g.status ? ` · ${LOAN_STATUS[g.status] ?? g.status}` : ''}
                      </span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      <StepActions
        back={<Link href="/customers" className="cf-btn cf-btn--secondary cf-btn--lg">Cancelar</Link>}
        nextLabel={found ? 'Usar estos datos y continuar' : 'Continuar'}
        onNext={onNext}
        nextDisabled={disabled || lookup === 'loading'}
      />
    </section>
  );
}
