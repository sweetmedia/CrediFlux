/** Texto del servidor (`detail` o `error`) de un error de axios/DRF; `fallback` si no trae. */
export function mensajeDeRoles(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: unknown } } | null)?.response?.data;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const b = data as Record<string, unknown>;
    for (const k of ['detail', 'error']) {
      const v = b[k];
      if (typeof v === 'string' && v.trim()) return v;
    }
    for (const v of Object.values(b)) {
      const t = Array.isArray(v) ? v.find((x) => typeof x === 'string') : v;
      if (typeof t === 'string' && t.trim()) return t;
    }
  }
  return fallback;
}
