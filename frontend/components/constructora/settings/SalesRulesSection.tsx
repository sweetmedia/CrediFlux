import { useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FieldRow } from '@/components/constructora/FieldRow';
import { SaveButton, SettingsSection, ToggleRow } from '@/components/constructora/settings/SettingsParts';
import { useSettingsSave } from '@/components/constructora/settings/useSettingsSave';
import { useBaselineDraft } from '@/components/constructora/settings/useBaselineDraft';
import { constructoraAPI } from '@/lib/api/constructora';
import { parseIntIn } from '@/lib/constructora/settings';
import type { ConstructoraSettings, ConstructoraSettingsPatch } from '@/types/constructora';

const FIELDS = [
  'allocate_oldest_first', 'replan_requires_reason', 'cancel_requires_totp', 'commission_pay_requires_totp',
  'hold_days', 'reminder_enabled', 'reminder_days',
] as const;
type Field = (typeof FIELDS)[number];
type Draft = Omit<Pick<ConstructoraSettings, Field>, 'hold_days' | 'reminder_days'> & { hold_days: string; reminder_days: string };

const TOTP_HINT = 'Pide el código de seguridad de un dueño o administrador.';
const TOTP_NOTE = 'Hace falta un dueño o administrador con 2FA configurada: sin ella nadie podrá autorizar.';

/** «Hay N separaciones sin pago con más de D días…»: lo que pasa mañana si se guarda ese bloqueo. */
function impactText(count: number, days: number): string {
  const d = `${days} ${days === 1 ? 'día' : 'días'}`;
  return count === 1
    ? `Hay 1 separación sin pago con más de ${d}. Se cancelará sola en la corrida de mañana a las 6:00 a. m. y su unidad volverá a estar disponible.`
    : `Hay ${count} separaciones sin pago con más de ${d}. Se cancelarán solas en la corrida de mañana a las 6:00 a. m. y sus unidades volverán a estar disponibles.`;
}

const toDraft = (s: ConstructoraSettings): Draft => ({
  allocate_oldest_first: s.allocate_oldest_first, replan_requires_reason: s.replan_requires_reason,
  cancel_requires_totp: s.cancel_requires_totp, commission_pay_requires_totp: s.commission_pay_requires_totp,
  hold_days: String(s.hold_days), reminder_enabled: s.reminder_enabled, reminder_days: String(s.reminder_days),
});

/** Cómo se aplican los pagos, qué pide código, cuánto dura una separación y el recordatorio al comprador. */
export function SalesRulesSection({ settings }: { settings: ConstructoraSettings }) {
  const { draft, set, changes: changesOf, commit } = useBaselineDraft(toDraft(settings));
  const [clientErrors, setClientErrors] = useState<Partial<Record<Field, string>>>({});
  const { submit, errors, pending } = useSettingsSave(FIELDS);
  // Encender o acortar el bloqueo puede cancelar separaciones mañana: antes de guardar se pregunta a cuántas.
  const [checking, setChecking] = useState(false);
  const checkBusy = useRef(false);
  const [impact, setImpact] = useState<{ count: number; days: number; body: ConstructoraSettingsPatch; keys: Field[] } | null>(null);
  const [impactError, setImpactError] = useState<string | null>(null);
  // Con el recordatorio apagado los días no cuentan: ni se validan ni se mandan.
  const { reminder_days: reminderDays, ...changesBase } = changesOf(FIELDS);
  const changes: Partial<Draft> = draft.reminder_enabled && reminderDays !== undefined ? { ...changesBase, reminder_days: reminderDays } : changesBase;
  const dirty = Object.keys(changes).length > 0;
  const error = (field: Field) => clientErrors[field] ?? errors[field];

  const send = (body: ConstructoraSettingsPatch, keys: Field[]) => submit(body, (saved) => commit(toDraft(saved), keys));

  async function onSave() {
    const next: typeof clientErrors = {};
    const body: ConstructoraSettingsPatch = {};
    for (const [key, value] of Object.entries(changes) as [Field, Draft[Field]][]) {
      if (key === 'hold_days' || key === 'reminder_days') {
        const [min, max, msg] = key === 'hold_days'
          ? [0, 90, 'Escribe un número entero entre 0 y 90.'] as const
          : [1, 15, 'Escribe un número entero entre 1 y 15.'] as const;
        const n = parseIntIn(String(value), min, max);
        if (n === null) next[key] = msg;
        else body[key] = n;
      } else {
        (body as Record<string, unknown>)[key] = value;
      }
    }
    setClientErrors(next);
    setImpactError(null);
    if (Object.keys(next).length > 0) return;
    const keys = Object.keys(changes) as Field[];
    const days = body.hold_days;
    // «Anterior» es lo que el servidor tiene hoy: de 0 (no vence) a algo, o a menos días.
    const shortens = days !== undefined && days !== 0 && (settings.hold_days === 0 || days < settings.hold_days);
    if (!shortens) { send(body, keys); return; }
    if (checkBusy.current) return;
    checkBusy.current = true;
    setChecking(true);
    try {
      const { count } = await constructoraAPI.holdImpact(days);
      if (count > 0) setImpact({ count, days, body, keys });
      else send(body, keys);
    } catch {
      setImpactError('No se pudo consultar cuántas separaciones se cancelarían. No se guardó nada. Intenta de nuevo.');
    } finally {
      checkBusy.current = false;
      setChecking(false);
    }
  }

  return (
    <SettingsSection id="cs-reglas" eyebrow="03 · Ventas" title="Reglas de las ventas" description="Cómo se aplican los pagos y qué acciones piden la autorización de un dueño o administrador.">
      <div>
        <ToggleRow
          id="rule-interest" label="Cobrar interés o mora" badge="No disponible" checked={false} disabled
          hint="En la constructora el inicial es capital fijo: no se cobra interés ni mora."
        />
        <ToggleRow
          id="rule-oldest" label="Aplicar cada pago al vencimiento más viejo"
          hint="Apagado, quien registra el pago elige a qué cuotas se aplica."
          checked={draft.allocate_oldest_first} onChange={(v) => set('allocate_oldest_first', v)}
        />
        <ToggleRow
          id="rule-replan" label="Reacomodar el plan pide un motivo"
          hint="Cada cambio guarda la versión anterior y queda en la auditoría."
          checked={draft.replan_requires_reason} onChange={(v) => set('replan_requires_reason', v)}
        />
        <ToggleRow
          id="rule-cancel" label="Cancelar una venta pide código" hint={TOTP_HINT}
          note={draft.cancel_requires_totp ? TOTP_NOTE : undefined}
          checked={draft.cancel_requires_totp} onChange={(v) => set('cancel_requires_totp', v)}
        />
        <ToggleRow
          id="rule-pay-commission" label="Pagar una comisión pide código" hint={TOTP_HINT}
          note={draft.commission_pay_requires_totp ? TOTP_NOTE : undefined}
          checked={draft.commission_pay_requires_totp} onChange={(v) => set('commission_pay_requires_totp', v)}
        />
        {(['cancel_requires_totp', 'commission_pay_requires_totp', 'allocate_oldest_first', 'replan_requires_reason'] as const).map((f) =>
          errors[f] ? <p key={f} className="cf-error" role="alert">{errors[f]}</p> : null,
        )}

        <div className="grid gap-6 py-5 sm:grid-cols-2">
          <FieldRow
            id="rule-hold" label="Días de bloqueo de una separación" error={error('hold_days')}
            hint="0 = no vence. Sólo las separaciones sin ningún pago se liberan solas al cumplirse los días; con un pago registrado la unidad sigue del comprador."
          >
            {(p) => <input {...p} type="number" inputMode="numeric" min={0} max={90} step={1} className="cf-input cf-input--mono" value={draft.hold_days} onChange={(e) => set('hold_days', e.target.value)} />}
          </FieldRow>
        </div>

        <ToggleRow
          id="rule-reminder" label="Enviar recordatorio de vencimiento"
          hint="El comprador recibe un aviso unos días antes de cada cuota. WhatsApp necesita la plantilla aprobada por Meta; mientras tanto el aviso va por correo."
          checked={draft.reminder_enabled} onChange={(v) => set('reminder_enabled', v)}
        />
        <div className="grid gap-6 py-4 sm:grid-cols-2">
          <FieldRow id="rule-reminder-days" label="Días antes del vencimiento" error={error('reminder_days')} hint="De 1 a 15 días.">
            {(p) => (
              <input
                {...p} type="number" inputMode="numeric" min={1} max={15} step={1} className="cf-input cf-input--mono"
                disabled={!draft.reminder_enabled} value={draft.reminder_days} onChange={(e) => set('reminder_days', e.target.value)}
              />
            )}
          </FieldRow>
        </div>

        {impactError && <p className="cf-error mb-3" role="alert">{impactError}</p>}
        <div className="flex justify-end">
          <SaveButton dirty={dirty} pending={pending || checking} onClick={() => void onSave()} />
        </div>
      </div>

      <ConfirmDialog
        open={impact !== null} onOpenChange={(open) => { if (!open) setImpact(null); }}
        title="¿Guardar los días de bloqueo?"
        description={impact ? impactText(impact.count, impact.days) : undefined}
        confirmLabel="Guardar de todos modos" variant="destructive"
        onConfirm={() => { if (impact) send(impact.body, impact.keys); }}
      />
    </SettingsSection>
  );
}
