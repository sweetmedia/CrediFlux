import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { FieldRow } from '@/components/constructora/FieldRow';
import { SaveButton, SettingsSection } from '@/components/constructora/settings/SettingsParts';
import { useSettingsSave } from '@/components/constructora/settings/useSettingsSave';
import { useBaselineDraft } from '@/components/constructora/settings/useBaselineDraft';
import { constructoraAPI } from '@/lib/api/constructora';
import { openPdf } from '@/lib/api/download';
import { constructoraError } from '@/lib/constructora/errors';
import type { ConstructoraSettings } from '@/types/constructora';

const MAX = 20000;

/**
 * Cláusulas de la promesa de compraventa. El aviso de modelo va siempre arriba del editor. «Ver ejemplo»
 * manda al servidor el texto que se está editando (sin guardarlo) y abre un PDF con datos ficticios.
 */
export function PromiseSection({ settings }: { settings: ConstructoraSettings }) {
  const { draft, set, changes, commit } = useBaselineDraft({ promise_clauses: settings.promise_clauses });
  const { submit, errors, pending } = useSettingsSave(['promise_clauses'] as const);
  const [previewing, setPreviewing] = useState(false);
  const previewBusy = useRef(false);
  const text = draft.promise_clauses;
  const dirty = Object.keys(changes(['promise_clauses'])).length > 0;

  async function preview() {
    // El estado llega un render tarde: la ref es la que evita dos pestañas con un doble clic.
    if (previewBusy.current) return;
    previewBusy.current = true;
    setPreviewing(true);
    try {
      await openPdf(constructoraAPI.promisePreviewUrl(), { promise_clauses: text });
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo generar el ejemplo.'));
    } finally {
      previewBusy.current = false;
      setPreviewing(false);
    }
  }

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
          hint={`Si lo dejas vacío se usan las cláusulas modelo, marcadas como «MODELO» en el PDF. «Ver ejemplo» usa lo que escribes aquí, aunque no lo hayas guardado. Hasta ${MAX.toLocaleString('en-US')} caracteres.`}
        >
          {(p) => <textarea {...p} rows={12} maxLength={MAX} className="cf-input" value={text} onChange={(e) => set('promise_clauses', e.target.value)} />}
        </FieldRow>
        <div className="flex justify-end gap-3">
          <button type="button" className="cf-btn cf-btn--secondary" disabled={previewing} onClick={() => void preview()}>Ver ejemplo</button>
          <SaveButton dirty={dirty} pending={pending} onClick={() => submit({ promise_clauses: text }, (saved) => commit({ promise_clauses: saved.promise_clauses }, ['promise_clauses']))} />
        </div>
      </div>
    </SettingsSection>
  );
}
