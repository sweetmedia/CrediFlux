import type { ReactNode } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';
import { useConfig } from '@/lib/contexts/ConfigContext';
import { formatIDNumber } from '@/lib/utils/id-formatter';
import {
  EMPLOYMENT_OPTIONS,
  HOUSING_OPTIONS,
  ID_TYPE_OPTIONS,
  RELATIONSHIP_OPTIONS,
  fechaCorta,
  filledReferences,
  labelOf,
  parseMoney,
  telVisible,
  type CustomerDraft,
} from '../schema';
import { StepActions, StepHeading } from './ui';

interface ConfirmarProps {
  draft: CustomerDraft;
  saving: boolean;
  onEdit: (step: number) => void;
  onBack: () => void;
  onCreate: () => void;
}

const VACIO = 'Sin completar';

function Item({ label, value, mono, wide }: { label: string; value?: string; mono?: boolean; wide?: boolean }) {
  return (
    <div className={wide ? 'col-span-2' : undefined}>
      <div className="cf-eyebrow mb-0.5 text-[9px] text-sage-500">{label}</div>
      <div className={`${mono ? 'font-mono tabular-nums ' : ''}text-[12px] ${value ? 'text-forest-900' : 'text-sage-500'} break-words`}>
        {value || VACIO}
      </div>
    </div>
  );
}

function Bloque({ title, step, onEdit, children }: { title: string; step: number; onEdit: (s: number) => void; children: ReactNode }) {
  return (
    <div className="px-4 py-5 sm:px-6">
      <div className="flex items-center justify-between mb-4">
        <span className="cf-eyebrow">{title}</span>
        <button
          type="button"
          className="cf-eyebrow hover:text-forest-900 transition-colors"
          aria-label={`Editar ${title.toLowerCase()}`}
          onClick={() => onEdit(step)}
        >
          Editar
        </button>
      </div>
      {children}
    </div>
  );
}

export function Confirmar({ draft, saving, onEdit, onBack, onCreate }: ConfirmarProps) {
  const moneda = useConfig().config.currency;
  const nombre = [draft.first_name, draft.apellido1, draft.apellido2].map((s) => s.trim()).filter(Boolean).join(' ');
  const idLabel = ID_TYPE_OPTIONS.find((o) => o.value === draft.id_type)?.label ?? 'Identificación';
  const ingreso = parseMoney(draft.monthly_income);
  const refs = filledReferences(draft);
  const direccion = [draft.address_line1, draft.sector, draft.city, draft.state].map((s) => s.trim()).filter(Boolean).join(', ');

  return (
    <section>
      <StepHeading title="Confirmar registro">
        <p className="text-[12px] text-sage-600">Revise los datos antes de guardar. Podrá editarlos después desde el perfil del cliente.</p>
      </StepHeading>

      <div className="rounded border border-forest-900/10 divide-y divide-forest-900/[0.06]" style={{ background: 'rgb(var(--bg-white))' }}>
        <Bloque title="Identidad" step={0} onEdit={onEdit}>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-3">
            <div className="col-span-2">
              <span className="font-display text-[15px] font-bold text-forest-900 break-words">{nombre || VACIO}</span>
              {draft.nickname.trim() ? <span className="ml-2 text-[12px] text-sage-600">«{draft.nickname.trim()}»</span> : null}
            </div>
            <Item label={idLabel} value={formatIDNumber(draft.id_number, draft.id_type)} mono />
            <Item label="Nacimiento" value={draft.date_of_birth ? fechaCorta(draft.date_of_birth) : ''} mono />
            <Item label="Lugar de nacimiento" value={draft.birth_place.trim()} wide />
          </div>
        </Bloque>
        <Bloque title="Contacto y dirección" step={1} onEdit={onEdit}>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-3">
            <Item label="Teléfono" value={draft.phone.trim() ? `${telVisible(draft.phone)}${draft.phone_whatsapp ? ' · WhatsApp' : ''}` : ''} mono />
            <Item label="Celular" value={draft.alternate_phone.trim() ? `${telVisible(draft.alternate_phone)}${draft.alternate_whatsapp ? ' · WhatsApp' : ''}` : ''} mono />
            <Item label="Dirección" value={direccion} wide />
            <Item label="Email" value={draft.email.trim()} wide />
          </div>
        </Bloque>
        <Bloque title="Información laboral" step={2} onEdit={onEdit}>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-3">
            <Item label="Ocupación" value={draft.occupation.trim() || labelOf(EMPLOYMENT_OPTIONS, draft.employment_status)} />
            <Item label="Empleador" value={draft.employer_name.trim()} />
            <Item label="Ingresos" value={ingreso !== undefined ? formatMoney(ingreso, `${simboloMoneda(moneda)} `) : ''} mono />
            <Item label="Supervisor" value={draft.supervisor_name.trim()} />
            <Item label="Vivienda" value={labelOf(HOUSING_OPTIONS, draft.housing_type)} />
          </div>
        </Bloque>
        <Bloque title="Referencias" step={3} onEdit={onEdit}>
          {refs.length === 0 ? (
            <div className="text-[12px] text-sage-500">Sin referencias por ahora.</div>
          ) : (
            <ul className="space-y-1.5">
              {refs.map((r, i) => (
                <li key={i} className="text-[12px] text-forest-900 break-words">
                  {r.full_name.trim()}
                  <span className="ml-2 font-mono text-[11px] text-sage-600 tabular-nums">
                    {telVisible(r.phone)} · {labelOf(RELATIONSHIP_OPTIONS, r.relationship)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Bloque>
      </div>

      <StepActions
        onBack={onBack}
        nextLabel={saving ? 'Creando cliente…' : 'Crear cliente'}
        nextIcon={saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Check aria-hidden="true" />}
        onNext={onCreate}
        nextDisabled={saving}
      />
    </section>
  );
}
