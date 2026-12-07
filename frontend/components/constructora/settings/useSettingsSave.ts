import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import { settingsFieldErrors } from '@/lib/constructora/settings';
import type { ConstructoraSettings, ConstructoraSettingsPatch } from '@/types/constructora';

/**
 * Guardado de una sección de `settings/`: manda sólo el `body` que se le da (los campos cambiados),
 * pinta bajo cada campo el error de su 400 y deja el formulario como estaba si falla. Un solo envío a la vez.
 */
export function useSettingsSave<N extends keyof ConstructoraSettingsPatch & string>(fields: readonly N[]) {
  const mutation = useConstructoraMutation((body: ConstructoraSettingsPatch) => constructoraAPI.patchSettings(body));
  const [errors, setErrors] = useState<Partial<Record<N, string>>>({});
  const busy = useRef(false);

  /** `onSaved` recibe la configuración completa que devolvió el servidor (ya normalizada). */
  function submit(body: ConstructoraSettingsPatch, onSaved?: (saved: ConstructoraSettings) => void) {
    if (busy.current || Object.keys(body).length === 0) return;
    busy.current = true;
    setErrors({});
    mutation.mutate(body, {
      onSuccess: (saved) => {
        toast.success('Cambios guardados');
        onSaved?.(saved);
      },
      onError: (err) => {
        const byField = settingsFieldErrors(err, fields, body);
        setErrors(byField);
        if (Object.keys(byField).length === 0) toast.error(constructoraError(err, 'No se pudo guardar la configuración.'));
      },
      onSettled: () => { busy.current = false; },
    });
  }

  return { submit, errors, setErrors, pending: mutation.isPending };
}
