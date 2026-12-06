/** Monto abreviado para KPIs móviles: 12450000 → «12.45M», 284600 → «284.6K», 950 → «950.00». */
export function montoCorto(valor: string | number): string {
  const n = typeof valor === 'number' ? valor : Number(valor);
  if (!Number.isFinite(n)) return '0.00';
  const abs = Math.abs(n);
  const signo = n < 0 ? '-' : '';
  const recorta = (x: number, dec: number) => String(Number(x.toFixed(dec)));
  if (abs >= 1_000_000) return `${signo}${recorta(abs / 1_000_000, 2)}M`;
  if (abs >= 1_000) return `${signo}${recorta(abs / 1_000, 1)}K`;
  return `${signo}${abs.toFixed(2)}`;
}
