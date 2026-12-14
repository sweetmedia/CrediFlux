import { RotateCw } from 'lucide-react';
import Link from '@/lib/navigation/link';
import type { ContractTemplate } from '@/lib/api/contracts';
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';
import { fechaCorta, parseMoney } from '@/app/customers/new/schema';
import { formatCedula } from '@/lib/utils/id-formatter';
import {
  FREQUENCIES,
  GUARANTOR_RELATIONSHIPS,
  LOAN_TYPES,
  METHODS,
  describeCollateral,
  firstPaymentDate,
  graciaPolitica,
  monedaDe,
  NO_SE_COMPARA,
  simboloDe,
  simboloPorDefecto,
} from '../schema';
import type { CalcResult } from '../useCalculations';
import type { CustomerProfile } from './Cliente';
import { Field, SecHead, fieldA11y, type LoanStepProps } from './ui';

export const SIN_PLANTILLA = 'No hay una plantilla de contrato activa para este tipo. Crea o activa una en Contratos › Plantillas.';

export interface TemplatesState {
  status: 'loading' | 'ok' | 'error';
  applicable: ContractTemplate[];
  retry: () => void;
}

interface Props extends LoanStepProps {
  profile: CustomerProfile | null;
  calc: CalcResult | undefined;
  templates: TemplatesState;
  fromContract: boolean;
  /** El servidor respondió `code: 'sin_plantilla'`. */
  sinPlantillaServidor: boolean;
  onEdit: (step: number) => void;
}

function Editar({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="text-[12px] text-sage-600 hover:text-forest-900" onClick={onClick}>
      Editar
    </button>
  );
}

export function Revision({ draft, set, errors, policy, disabled, profile, calc, templates, fromContract, sinPlantillaServidor, onEdit }: Props) {
  const simbolo = simboloDe(draft, policy);
  const tipo = LOAN_TYPES.find((t) => t.value === draft.loan_type)?.label ?? '—';
  const metodo = METHODS.find((m) => m.value === draft.interest_type);
  const frecuencia = FREQUENCIES.find((f) => f.value === draft.payment_frequency)?.label.toLowerCase() ?? '';
  const monto = parseMoney(draft.principal_amount) ?? 0;
  const primer = firstPaymentDate(draft.disbursement_date, draft.payment_frequency, draft.payday, graciaPolitica(policy));
  // Las garantías se tasan en la moneda por defecto: con otra, el LTV no tiene sentido.
  const ltvComparable = monedaDe(draft, policy) === (policy?.default_currency || 'DOP');
  const totalTasado = draft.collaterals.reduce((s, c) => s + (parseMoney(c.estimated_value) ?? 0), 0);
  const sinPlantilla = sinPlantillaServidor || (templates.status === 'ok' && templates.applicable.length === 0);
  const contratoError = errors.contract_template;

  return (
    <div>
      <SecHead
        n={6}
        title="Revisión"
        desc="Al crearla, la solicitud queda Por aprobar con su contrato pendiente de firma. Nada se desembolsa todavía."
      />

      <div className="rail-h">
        <span>Cliente</span>
        <Editar onClick={() => onEdit(0)} />
      </div>
      <dl className="dl">
        <div>
          <dt>Nombre</dt>
          <dd>{profile?.full_name || draft.customer_name || '—'}</dd>
        </div>
        <div>
          <dt>Cédula</dt>
          <dd className="cf-mono">{profile?.id_number ? formatCedula(profile.id_number) : '—'}</dd>
        </div>
        <div>
          <dt>Ingreso · score</dt>
          <dd>
            <span className="cf-mono">{profile?.monthly_income ? formatMoney(profile.monthly_income, `${simboloMoneda(profile.monthly_income_currency ?? 'DOP')} `, 0) : '—'}</span> ·{' '}
            <span className="cf-mono">{profile?.credit_score ?? '—'}</span>
          </dd>
        </div>
      </dl>

      <div className="rail-h mt-8">
        <span>Préstamo y términos</span>
        <Editar onClick={() => onEdit(2)} />
      </div>
      <dl className="dl">
        <div>
          <dt>Tipo · monto</dt>
          <dd>
            {tipo} · <span className="cf-mono">{formatMoney(monto, `${simbolo} `)}</span>
          </dd>
        </div>
        <div>
          <dt>Método · tasa</dt>
          <dd>
            {metodo?.short} · <span className="cf-mono">{draft.interest_rate}%</span> mensual
          </dd>
        </div>
        <div>
          <dt>Plazo · frecuencia</dt>
          <dd>
            <span className="cf-mono">{calc?.schedule.length ?? '—'}</span> cuotas · {frecuencia}
          </dd>
        </div>
        <div>
          <dt>Cuota</dt>
          <dd className="cf-mono font-medium">
            {calc ? `${formatMoney(calc.payment_amount, `${simbolo} `)}${metodo?.fixed ? '' : ' (1ra)'}` : '—'}
          </dd>
        </div>
        <div>
          <dt>Interés total · total a pagar</dt>
          <dd className="cf-mono">{calc ? `${formatMoney(calc.total_interest, `${simbolo} `)} · ${formatMoney(calc.total_loan, `${simbolo} `)}` : '—'}</dd>
        </div>
        <div>
          <dt>Desembolso · primer pago</dt>
          <dd className="cf-mono">
            {fechaCorta(draft.disbursement_date)} · {primer ? fechaCorta(primer) : '—'}
          </dd>
        </div>
        {draft.purpose.trim() ? (
          <div>
            <dt>Propósito</dt>
            <dd className="break-words">{draft.purpose}</dd>
          </div>
        ) : null}
      </dl>

      <div className="rail-h mt-8">
        <span>Respaldo</span>
        <Editar onClick={() => onEdit(3)} />
      </div>
      <dl className="dl">
        <div>
          <dt>Garantía</dt>
          <dd className="break-words">
            {draft.collaterals.length
              ? draft.collaterals.map((c) => `${describeCollateral(c)} · tasado ${formatMoney(parseMoney(c.estimated_value) ?? 0, `${simboloPorDefecto(policy)} `, 0)}`).join('; ')
              : 'Sin garantía'}
          </dd>
        </div>
        {totalTasado > 0 && monto > 0 ? (
          <div>
            <dt>LTV</dt>
            {ltvComparable ? (
              <dd className="cf-mono">{((monto / totalTasado) * 100).toFixed(1)}%</dd>
            ) : (
              <dd className="cf-mono" title={NO_SE_COMPARA}>
                —<span className="block font-sans text-[11px] text-sage-600">{NO_SE_COMPARA}</span>
              </dd>
            )}
          </div>
        ) : null}
        <div>
          <dt>Garantes</dt>
          <dd className="break-words">
            {draft.guarantors.length
              ? draft.guarantors
                  .map((g) => `${g.first_name} ${g.last_name} · ${GUARANTOR_RELATIONSHIPS.find((r) => r.value === g.relationship)?.label.toLowerCase() ?? ''}`)
                  .join('; ')
              : 'Sin garantes'}
          </dd>
        </div>
      </dl>

      <section aria-labelledby="contrato-h" className={`mt-8 ${fromContract ? 'record' : ''}`}>
        <div className="rail-h">
          <span id="contrato-h">Contrato</span>
        </div>
        {fromContract ? <p className="pt-3 text-[12px] text-forest-900">El contrato se genera junto con la solicitud.</p> : null}
        {sinPlantilla ? (
          <div className="pt-3">
            <p role="alert" className="text-[13px] text-forest-900">
              {SIN_PLANTILLA}{' '}
              <Link href="/contract-templates" className="underline underline-offset-4">
                Ir a Plantillas
              </Link>
            </p>
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm mt-2" onClick={templates.retry}>
              <RotateCw aria-hidden="true" /> Volver a cargar plantillas
            </button>
          </div>
        ) : templates.status === 'loading' ? (
          <p className="pt-3 text-[12px] text-sage-600" aria-live="polite">
            Cargando plantillas…
          </p>
        ) : templates.status === 'error' ? (
          <p role="alert" className="pt-3 text-[12px] text-sage-700 flex flex-wrap items-center gap-2">
            No se pudieron cargar las plantillas; al crear se usará la plantilla por defecto del tipo.
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={templates.retry}>
              <RotateCw aria-hidden="true" /> Reintentar
            </button>
          </p>
        ) : (
          <div className="grid gap-6 pt-4">
            <Field id="contract_template" label="Plantilla de contrato" error={contratoError}>
              <select
                {...fieldA11y('contract_template', contratoError)}
                className="cf-select-line"
                value={draft.contract_template}
                disabled={disabled}
                onChange={(e) => set('contract_template', e.target.value)}
              >
                {templates.applicable.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.is_default ? ' (por defecto)' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field id="special_terms" label="Términos especiales" error={errors.special_terms} hint="Opcional. Se agregan al contrato.">
              <textarea
                {...fieldA11y('special_terms', errors.special_terms, 'hint')}
                className="cf-input"
                rows={3}
                value={draft.special_terms}
                disabled={disabled}
                onChange={(e) => set('special_terms', e.target.value)}
              />
            </Field>
          </div>
        )}
        {contratoError && !sinPlantilla && templates.status !== 'ok' ? (
          <p id="contract_template-error" className="cf-error mt-2">
            {contratoError}
          </p>
        ) : null}
      </section>
    </div>
  );
}
