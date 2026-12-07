import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { FieldRow } from '@/components/constructora/FieldRow';
import { SaveButton, SettingsSection } from '@/components/constructora/settings/SettingsParts';
import { useSettingsSave } from '@/components/constructora/settings/useSettingsSave';
import type { ConstructoraSettings } from '@/types/constructora';

const MAX = 20000;

/**
 * Cláusulas de la promesa de compraventa. El aviso de modelo va siempre arriba del editor. No hay
 * «Ver ejemplo»: el servidor sólo genera la promesa de una venta real (`sales/{id}/promise.pdf`).
 */
export function PromiseSection({ settings }: { settings: ConstructoraSettings }) {
  const [text, setText] = useState(settings.promise_clauses);
  const { submit, errors, pending } = useSettingsSave(['promise_clauses'] as const);
  const dirty = text !== settings.promise_clauses;

  return (
    <SettingsSection
      id="cs-promesa" eyebrow="04 · Documentos" title="Promesa de compraventa"
      description="Las cláusulas que salen en el PDF de la promesa de cada venta."
    >
      <div className="space-y-4">
        <Alert role="note">
          <AlertDescription>
            <strong>Modelo — revisar con su abogado.</strong>
            <span className="block">CrediFlux no da asesoría legal: el texto de la promesa es responsabilidad de la constructora.</span>
          </AlertDescription>
        </Alert>
        <FieldRow
          id="cs-clauses" label="Cláusulas de la promesa" error={errors.promise_clauses}
          hint={`Si lo dejas vacío se usan las cláusulas modelo, marcadas como «MODELO» en el PDF. Hasta ${MAX.toLocaleString('en-US')} caracteres.`}
        >
          {(p) => <textarea {...p} rows={12} maxLength={MAX} className="cf-input" value={text} onChange={(e) => setText(e.target.value)} />}
        </FieldRow>
        <div className="flex justify-end">
          <SaveButton dirty={dirty} pending={pending} onClick={() => submit({ promise_clauses: text })} />
        </div>
      </div>
    </SettingsSection>
  );
}
