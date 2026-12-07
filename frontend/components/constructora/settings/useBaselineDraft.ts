import { useState } from 'react';
import { changedFields } from '@/lib/constructora/settings';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Borrador de una sección con una «línea base»: lo último que el servidor dijo cuando el borrador se
 * armó (o se guardó). Sólo se manda lo que difiere de la base, no de los datos vivos: así un campo que
 * otra persona cambió después no se revierte al guardar otro.
 *
 * `server` es el estado del servidor con la forma del borrador. Cuando cambia, cada campo que la persona
 * no ha tocado (borrador igual a la base) toma el valor nuevo; los tocados se respetan.
 * `commit` se llama con la respuesta de un guardado: los campos mandados quedan como el servidor los dejó
 * (normalizados) en el borrador y en la base.
 */
export function useBaselineDraft<T extends object>(server: T) {
  const [draft, setDraft] = useState<T>(server);
  const [baseline, setBaseline] = useState<T>(server);
  const [seen, setSeen] = useState<T>(server);

  if (!same(seen, server)) {
    // Se ajusta al renderizar (patrón de React para derivar estado de props), sin efecto.
    setSeen(server);
    const nextDraft = { ...draft };
    const nextBase = { ...baseline };
    for (const key of Object.keys(server) as (keyof T)[]) {
      if (same(draft[key], baseline[key])) {
        nextDraft[key] = server[key];
        nextBase[key] = server[key];
      }
    }
    setDraft(nextDraft);
    setBaseline(nextBase);
  }

  function set<K extends keyof T>(key: K, value: T[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  function changes<K extends keyof T>(keys: readonly K[]) {
    return changedFields(draft, baseline, keys);
  }

  function commit(saved: T, keys: readonly (keyof T)[]) {
    setDraft((d) => {
      const next = { ...d };
      for (const k of keys) next[k] = saved[k];
      return next;
    });
    setBaseline((b) => {
      const next = { ...b };
      for (const k of keys) next[k] = saved[k];
      return next;
    });
  }

  return { draft, set, changes, commit };
}
