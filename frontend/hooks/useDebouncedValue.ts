import { useEffect, useState } from 'react';

/** `value` después de `ms` sin cambios (búsquedas y vistas previas que van al servidor). */
export function useDebouncedValue<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}
