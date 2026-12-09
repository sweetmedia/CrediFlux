/** Etiquetas y formatos de la lista, el alta y el detalle de pagos. */
import { createElement } from 'react';
import { PAYMENT_METHOD, diaMes, money } from '../customers/format';

export { amount, diaMes, fecha, fechaCelda, money } from '../customers/format';

export const PAYMENT_STATUS: Record<string, { label: string; cls: string }> = {
  completed: { label: 'Completado', cls: 'cf-badge--activo' },
  pending: { label: 'Pendiente', cls: 'cf-badge--pendiente' },
  failed: { label: 'Fallido', cls: 'cf-badge--vencido' },
  reversed: { label: 'Revertido', cls: 'cf-badge--inactivo' },
  cancelled: { label: 'Anulado', cls: 'cf-badge--inactivo' },
};

export const PAYMENT_METHOD_LABEL: Record<string, string> = PAYMENT_METHOD;

/** Estados cuyo dinero no cuenta (se muestran tachados y no suman). */
export const SIN_EFECTO = ['reversed', 'cancelled', 'failed'];

/** «14:41» en hora local; vacío si la fecha no se puede leer. */
export function hora(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** «10 abr · 14:41»: día del pago y hora en que se registró. */
export function fechaHora(fechaPago: string | null | undefined, creado: string | null | undefined): string {
  const h = hora(creado);
  return h ? `${diaMes(fechaPago)} · ${h}` : diaMes(fechaPago);
}

function num(v: number | string | null | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Barra del reparto de un pago entre mora, interés y capital. */
export function PayBar({
  mora,
  interes,
  capital,
  moneda,
}: {
  mora: number | string | null | undefined;
  interes: number | string | null | undefined;
  capital: number | string | null | undefined;
  moneda: string;
}) {
  const partes = [
    { cls: 'pay-bar__mora', v: num(mora) },
    { cls: 'pay-bar__int', v: num(interes) },
    { cls: 'pay-bar__cap', v: num(capital) },
  ];
  const total = partes.reduce((s, p) => s + p.v, 0);
  const label =
    total > 0
      ? `Mora ${money(mora, moneda)}, interés ${money(interes, moneda)}, capital ${money(capital, moneda)}`
      : 'Sin reparto registrado';
  return createElement(
    'span',
    { className: 'pay-bar', role: 'img', 'aria-label': label, title: label },
    ...partes
      .filter((p) => p.v > 0)
      .map((p) => createElement('i', { key: p.cls, className: p.cls, style: { width: `${(p.v / total) * 100}%` } })),
  );
}
