/** Fechas del módulo. Llegan como `YYYY-MM-DD`: se formatean sin pasar por `Date` (que las corre un día por la zona horaria). */
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

function parts(iso: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** «dic 2029»; vacío si no hay fecha. */
export function formatMonthYear(iso: string | null | undefined): string {
  const p = iso ? parts(iso) : null;
  return p ? `${MONTHS[p[1] - 1]} ${p[0]}` : '';
}

/** «12 abr 2026»; vacío si no hay fecha. */
export function formatShortDate(iso: string | null | undefined): string {
  const p = iso ? parts(iso) : null;
  return p ? `${p[2]} ${MONTHS[p[1] - 1]} ${p[0]}` : '';
}
