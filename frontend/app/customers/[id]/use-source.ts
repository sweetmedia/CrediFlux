/** Una fuente de datos de la ficha con su estado propio (carga, error, sin permiso). */
import { useCallback, useEffect, useState } from 'react';

export type SourceStatus = 'loading' | 'ok' | 'error' | 'denied';

export interface Source<T> {
  status: SourceStatus;
  data: T;
  retry: () => void;
}

/**
 * `load` en null = no aplica (sin permiso o falta lo que necesita): queda en
 * `denied` y no pide nada. `key` cambia cuando hay que volver a pedir.
 */
export function useSource<T>(load: (() => Promise<T>) | null, empty: T, key: string): Source<T> {
  const [state, setState] = useState<{ status: SourceStatus; data: T }>({ status: load ? 'loading' : 'denied', data: empty });
  const [intento, setIntento] = useState(0);
  const activo = load !== null;

  useEffect(() => {
    if (!load) {
      setState({ status: 'denied', data: empty });
      return;
    }
    let vivo = true;
    setState((s) => ({ status: 'loading', data: s.data }));
    load().then(
      (data) => vivo && setState({ status: 'ok', data }),
      () => vivo && setState((s) => ({ status: 'error', data: s.data })),
    );
    return () => {
      vivo = false;
    };
    // `load` cambia en cada render; lo que importa es `key`, si aplica y el reintento.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, activo, intento]);

  const retry = useCallback(() => setIntento((n) => n + 1), []);
  return { ...state, retry };
}
