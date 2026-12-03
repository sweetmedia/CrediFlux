import type { Lead } from '@/types/constructora';

export const DAY_MS = 24 * 3600 * 1000;

/** Un prospecto nuevo sin contactar en más de 24 h. Única definición: KPI e insignia la comparten. */
export const isStale = (lead: Pick<Lead, 'status' | 'created_at'>, now: number) =>
  lead.status === 'nuevo' && now - Date.parse(lead.created_at) > DAY_MS;

/**
 * Número para `wa.me`: sólo dígitos y con código de país. Diez dígitos son un número local de la
 * numeración norteamericana (RD incluida) y llevan `1` delante; once que empiezan en 1, tal cual;
 * con menos de diez no hay enlace. Otros largos (internacionales) van como están.
 */
export function whatsappNumber(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10) return null;
  return digits.length === 10 ? `1${digits}` : digits;
}
