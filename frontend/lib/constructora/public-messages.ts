/** Textos fijos de la página pública de disponibilidad. */
export const INVALID_LINK = 'Enlace no válido';
export const RATE_LIMITED = 'Demasiadas solicitudes, intente más tarde';

/** Forma de las claves públicas: `pk_live_` + 32 hex (`settings_api.generate_key`); se acepta algo más ancho. */
export const PUBLIC_KEY_SHAPE = /^pk_live_[A-Za-z0-9]{16,64}$/;

export function isPublicKeyShape(key: string): boolean {
  return PUBLIC_KEY_SHAPE.test(key);
}

/** «(en 30 s)» / «(en 2 min)» a partir de `Retry-After` en segundos; vacío si no lo hay. */
export function retryWait(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return '';
  return seconds < 60 ? ` (en ${Math.ceil(seconds)} s)` : ` (en ${Math.ceil(seconds / 60)} min)`;
}

/** Texto del 429 con la espera si se conoce. */
export function rateLimitedMessage(seconds?: number | null): string {
  return `${RATE_LIMITED}${retryWait(seconds)}`;
}
