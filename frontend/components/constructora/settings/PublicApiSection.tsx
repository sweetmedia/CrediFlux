import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ListEditor } from '@/components/constructora/settings/ListEditor';
import { SaveButton, SettingsSection } from '@/components/constructora/settings/SettingsParts';
import { useSettingsSave } from '@/components/constructora/settings/useSettingsSave';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { formatShortDate } from '@/lib/constructora/dates';
import { constructoraError } from '@/lib/constructora/errors';
import { MAX_ORIGINS, maskKey } from '@/lib/constructora/settings';
import type { ConstructoraSettings } from '@/types/constructora';

/** Copia al portapapeles sin repetir el texto en ningún aviso (la clave no sale en toasts). */
async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error('No se pudo copiar. Selecciónalo y cópialo a mano.');
  }
}

/** Clave pública de la web (enmascarada, con «Mostrar», «Copiar» y «Rotar clave») y las páginas que pueden usarla. */
export function PublicApiSection({ settings }: { settings: ConstructoraSettings }) {
  const [revealed, setRevealed] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const [origins, setOrigins] = useState(settings.allowed_origins);
  const [clientError, setClientError] = useState<string | null>(null);
  const { submit, errors, pending } = useSettingsSave(['allowed_origins'] as const);
  const rotate = useConstructoraMutation(() => constructoraAPI.rotateKey());
  const rotateBusy = useRef(false);

  const key = fresh ?? settings.public_key;
  const dirty = JSON.stringify(origins) !== JSON.stringify(settings.allowed_origins);

  function onSave() {
    if (origins.length > MAX_ORIGINS) {
      setClientError(`Como máximo ${MAX_ORIGINS} páginas.`);
      return;
    }
    setClientError(null);
    submit({ allowed_origins: origins });
  }

  async function confirmRotate() {
    if (rotateBusy.current) return;
    rotateBusy.current = true;
    try {
      const res = await rotate.mutateAsync();
      setFresh(res.public_key);
      setRevealed(true);
      toast.success('Clave rotada. La anterior ya no funciona.');
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo rotar la clave.'));
    } finally {
      rotateBusy.current = false;
    }
  }

  return (
    <SettingsSection
      id="cs-api" eyebrow="05 · Página web" title="Página web y API pública"
      description="Tu programador conecta la página web de la constructora con esta clave. Sólo deja leer la disponibilidad y enviar solicitudes."
    >
      <div className="space-y-6">
        <div>
          <div className="cf-label">Clave pública</div>
          {key ? (
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <code className="cf-mono break-all rounded border border-forest-900/10 bg-white px-3 py-2 text-[13px]">{revealed ? key : maskKey(key)}</code>
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" aria-pressed={revealed} onClick={() => setRevealed((v) => !v)}>
                {revealed ? 'Ocultar' : 'Mostrar'}
              </button>
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={() => void copy(key, 'Clave copiada')}>Copiar</button>
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={rotate.isPending} onClick={() => setRotating(true)}>Rotar clave</button>
            </div>
          ) : (
            <div className="mt-1 flex items-center gap-3">
              <span className="text-[13px] text-sage-600">Todavía no hay clave: la API pública está apagada.</span>
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={rotate.isPending} onClick={() => setRotating(true)}>Rotar clave</button>
            </div>
          )}
          <p className="cf-hint">
            {settings.public_key_rotated_at && !fresh
              ? `Última rotación: ${formatShortDate(settings.public_key_rotated_at)}.`
              : fresh ? 'Clave nueva: pásasela a tu programador.' : 'Nunca se ha rotado.'}
          </p>
        </div>

        <ListEditor
          id="cs-origins" label="Páginas que pueden usar la clave" value={origins}
          onChange={(v) => { setOrigins(v); setClientError(null); }}
          error={clientError ?? errors.allowed_origins} placeholder="https://martinsa.com.do"
          hint={`Una por línea, con http:// o https://, sin ruta ni comodines. Cualquier otra página queda bloqueada. Hasta ${MAX_ORIGINS}.`}
          inputMode="url"
        />
        <div className="flex justify-end">
          <SaveButton dirty={dirty} pending={pending} onClick={onSave} />
        </div>

        <div className="rounded border border-forest-900/10 bg-white p-4">
          <h3 className="font-medium text-forest-900">Para tu programador</h3>
          <p className="mt-1 text-[13px] text-sage-600">
            Disponibilidad: <code className="cf-mono">GET /api/public/v1/projects/&#123;código&#125;/units/</code> · Solicitudes: <code className="cf-mono">POST /api/public/v1/projects/&#123;código&#125;/inquiries/</code> con el encabezado <code className="cf-mono">X-CrediFlux-Key</code>. La guía completa es el documento «api-publica» de Constructora.
          </p>
          <p className="mt-2 text-[13px] text-sage-600">¿Sin programador? La página de disponibilidad de ejemplo ya funciona: se comparte como link.</p>
          <button
            type="button" className="cf-btn cf-btn--secondary cf-btn--sm mt-3" disabled={!key}
            onClick={() => void copy(`${window.location.origin}/disponibilidad?key=${key}`, 'Link copiado')}
          >
            Copiar link de disponibilidad
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={rotating} onOpenChange={setRotating}
        title="¿Rotar la clave pública?"
        description="La clave anterior deja de funcionar al instante: la página web de la constructora dejará de mostrar la disponibilidad hasta que tu programador ponga la clave nueva."
        confirmLabel="Rotar la clave" variant="destructive"
        onConfirm={confirmRotate}
      />
    </SettingsSection>
  );
}
