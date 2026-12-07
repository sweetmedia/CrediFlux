/** Utilidades de Configuración › Constructora: listas por línea, errores de DRF, tasas y clave pública. */
import type { RateSide } from '@/types/constructora';

export const MAX_ORIGINS = 20;
export const MAX_RECIPIENTS = 10;

export const RATE_SIDE_LABELS: Record<RateSide, string> = {
  auto: 'Automática: venta para pagos en RD$, compra para pagos en US$',
  sell: 'Siempre la tasa de venta',
  buy: 'Siempre la tasa de compra',
  manual: 'La pone la oficina cada día',
};

/** Texto de una lista de una línea por elemento → elementos sin espacios ni líneas vacías. */
export function parseLines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean);
}

/**
 * Errores de campo de un 400 de DRF para los campos de `names`. Además de `{campo: ['msg']}` entiende
 * el de una lista con hijos inválidos (`{campo: {'1': ['msg']}}`, que sale como «Línea 2: msg»).
 */
export function settingsFieldErrors<N extends string>(err: unknown, names: readonly N[]): Partial<Record<N, string>> {
  const res = (err as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (res?.status !== 400 || !res.data || typeof res.data !== 'object' || Array.isArray(res.data)) return {};
  const out: Partial<Record<N, string>> = {};
  for (const name of names) {
    const raw = (res.data as Record<string, unknown>)[name];
    if (typeof raw === 'string' && raw) out[name] = raw;
    else if (Array.isArray(raw) && typeof raw[0] === 'string' && raw[0]) out[name] = raw[0];
    else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const [index, messages] = Object.entries(raw as Record<string, unknown>)[0] ?? [];
      const text = Array.isArray(messages) ? messages[0] : messages;
      if (typeof text === 'string' && text) out[name] = /^\d+$/.test(index ?? '') ? `Línea ${Number(index) + 1}: ${text}` : text;
    }
  }
  return out;
}

/** Los campos de `keys` cuyo valor del borrador difiere del guardado (comparación por valor). */
export function changedFields<T extends object, K extends keyof T>(draft: T, saved: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const key of keys) {
    if (JSON.stringify(draft[key]) !== JSON.stringify(saved[key])) out[key] = draft[key];
  }
  return out;
}

/** Entero entre `min` y `max` escrito en un campo de texto; null si no lo es. */
export function parseIntIn(text: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

/** Tasa de cambio escrita a mano → «62.8500» (mayor que 0, hasta 4 decimales); null si no vale. */
export function normalizeRate(text: string): string | null {
  const t = text.trim();
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(t);
  if (!m) return null;
  const frac = (m[2] ?? '').padEnd(4, '0');
  if (/^0*$/.test(m[1]) && /^0*$/.test(frac)) return null;
  return `${m[1]}.${frac}`;
}

/** La clave pública sin mostrarla entera: prefijo, puntos y los últimos 4. */
export function maskKey(key: string): string {
  if (!key) return '';
  const prefix = key.startsWith('pk_live_') ? 'pk_live_' : '';
  const rest = key.slice(prefix.length);
  return `${prefix}${'•'.repeat(Math.max(rest.length - 4, 8))}${rest.slice(-4)}`;
}
