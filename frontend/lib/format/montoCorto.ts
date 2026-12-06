/** Monto abreviado para KPIs móviles: 12450000 → «12.45M», 284600 → «284.6K», 950 → «950.00». */
export function montoCorto(valor: string | number): string {
  const n = typeof valor === 'number' ? valor : Number(valor);
  if (!Number.isFinite(n)) return '0.00';
  const recorta = (x: number, dec: number) => String(Number(x.toFixed(dec)));
  const abs = Math.abs(n);
  // Se redondea antes de elegir el rango: 999999 → «1M», no «1000K».
  const signo = (r: number) => (n < 0 && r !== 0 ? '-' : '');
  if (Number(recorta(abs / 1_000, 1)) >= 1_000) return `${signo(1)}${recorta(abs / 1_000_000, 2)}M`;
  if (abs >= 1_000_000) return `${signo(1)}${recorta(abs / 1_000_000, 2)}M`;
  if (abs >= 1_000) return `${signo(1)}${recorta(abs / 1_000, 1)}K`;
  const r = Number(abs.toFixed(2));
  return `${signo(r)}${abs.toFixed(2)}`;
}
