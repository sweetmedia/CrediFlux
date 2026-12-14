/** Formatos compartidos por la lista, la ficha y la edición del cliente. */
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';
import { fechaCorta, fechaTabla } from './new/schema';

export const CUSTOMER_STATUS: Record<string, { label: string; badge: string }> = {
  active: { label: 'Activo', badge: 'cf-badge--activo' },
  inactive: { label: 'Inactivo', badge: 'cf-badge--inactivo' },
  blacklisted: { label: 'Lista negra', badge: 'cf-badge--vencido' },
};

export const LOAN_STATUS: Record<string, { label: string; badge: string }> = {
  pending: { label: 'Pendiente', badge: 'cf-badge--pendiente' },
  approved: { label: 'Aprobado', badge: 'cf-badge--pendiente' },
  active: { label: 'Al día', badge: 'cf-badge--activo' },
  defaulted: { label: 'En mora', badge: 'cf-badge--mora' },
  paid: { label: 'Saldado', badge: 'cf-badge--liquidado' },
  written_off: { label: 'Castigado', badge: 'cf-badge--vencido' },
  rejected: { label: 'Rechazado', badge: 'cf-badge--inactivo' },
};

export const PAYMENT_METHOD: Record<string, string> = {
  cash: 'Efectivo',
  check: 'Cheque',
  bank_transfer: 'Transferencia',
  card: 'Tarjeta',
  mobile_payment: 'Pago móvil',
};

/** «RD$ 12,345.00» / «US$ 12,345.00» según la moneda; sin decimales con `decimals = 0`. */
export function money(n: number | string | null | undefined, moneda: string, decimals = 2): string {
  return formatMoney(n, simboloMoneda(moneda) + ' ', decimals);
}

/** Monto sin símbolo (para KpiStrip con `currency`). */
export function amount(n: number | string | null | undefined, decimals = 0): string {
  return formatMoney(n, '', decimals);
}

/** «15 · may · 2026»; vacío → «—». */
export function fecha(iso: string | null | undefined): string {
  return iso ? fechaCorta(iso) : '—';
}

/** «26 sep»: columnas donde el año ya se lee en otra (p. ej. «Pagada» junto a «Vence»). */
export function diaMes(iso: string | null | undefined): string {
  return iso ? fechaTabla(iso).replace(/ \d{4}$/, '') : '—';
}

/** Fecha compacta para celdas de tabla («26 sep 2026»). */
export function fechaCelda(iso: string | null | undefined): string {
  return iso ? fechaTabla(iso) : '—';
}

/** «+18095551234» → «809-555-1234»; otros formatos se dejan como vienen. */
export function telRD(value: string | null | undefined): string {
  const v = (value ?? '').trim();
  if (!v) return '';
  const d = v.replace(/\D/g, '');
  const n = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
  if (n.length === 10) return `${n.slice(0, 3)}-${n.slice(3, 6)}-${n.slice(6)}`;
  return v;
}

/** Número para wa.me: sólo dígitos, con 1 delante si es de RD sin código. */
export function waNumber(value: string | null | undefined): string {
  const d = (value ?? '').replace(/\D/g, '');
  return d.length === 10 ? `1${d}` : d;
}

export function iniciales(nombre: string): string {
  return nombre
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');
}

/** Días entre hoy y `iso` (negativo si ya pasó). */
export function diasHasta(iso: string, hoy: Date = new Date()): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return 0;
  const d = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const h = Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  return Math.round((d - h) / 86_400_000);
}

export function edad(iso: string | null | undefined, hoy: Date = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return null;
  let e = hoy.getFullYear() - Number(m[1]);
  if (hoy.getMonth() + 1 < Number(m[2]) || (hoy.getMonth() + 1 === Number(m[2]) && hoy.getDate() < Number(m[3]))) e -= 1;
  return e;
}
