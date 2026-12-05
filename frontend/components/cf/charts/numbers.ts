/** La API manda dinero y porcentajes como string («12345.00»); null/NaN cuentan como 0. */
export function aNumero(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN;
  return Number.isFinite(n) ? n : 0;
}

/** Etiqueta corta para el eje: 2.5 M, 250 mil, 900. */
export function compacto(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${trim(v / 1_000_000)} M`;
  if (abs >= 1_000) return `${trim(v / 1_000)} mil`;
  return trim(v);
}

function trim(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

/** Tope "redondo" del eje (1, 2, 2.5 o 5 × 10^n) y sus marcas. */
export function escala(max: number, marcas = 4): number[] {
  if (max <= 0) return [0];
  const bruto = max / marcas;
  const pot = 10 ** Math.floor(Math.log10(bruto));
  const paso = [1, 2, 2.5, 5, 10].map((m) => m * pot).find((p) => p >= bruto) ?? 10 * pot;
  const n = Math.ceil(max / paso);
  return Array.from({ length: n + 1 }, (_, i) => Math.round(i * paso * 1e6) / 1e6);
}
