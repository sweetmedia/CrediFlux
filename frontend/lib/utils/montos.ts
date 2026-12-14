import { montoCorto } from '@/lib/format/montoCorto';
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';

/** Total monetario de la API: `{ DOP: '1200000.00', USD: '15000.00' }`. No se convierte entre monedas. */
export type Montos = Record<string, string | number>;

const num = (v: string | number | null | undefined): number => {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
};

/** La moneda por defecto primero (si está) y el resto por código. */
export function ordenarMontos(m: Montos, defecto: string): Montos {
  const claves = Object.keys(m).sort((a, b) => Number(a !== defecto) - Number(b !== defecto) || a.localeCompare(b));
  return Object.fromEntries(claves.map((c) => [c, m[c]]));
}

/**
 * La moneda de un KPI que es porcentaje (se calcula dentro de una sola moneda): la por defecto
 * si tiene datos en alguno de `totales`; si no, la primera, por código, que los tenga; sin
 * ninguna, la por defecto. Misma regla que los tableros del backend.
 */
export function monedaConDatos(totales: Montos[], defecto: string): string {
  const con = new Set<string>();
  for (const t of totales) for (const [c, v] of Object.entries(t)) if (num(v) !== 0) con.add(c);
  if (!con.size || con.has(defecto)) return defecto;
  return [...con].sort()[0];
}

/** Suma `monto` por moneda, en orden de primera aparición; se salta los vacíos. */
export function sumarPorMoneda<T>(
  filas: T[],
  moneda: (f: T) => string,
  monto: (f: T) => number | string | null | undefined,
): Montos {
  const total: Record<string, number> = {};
  for (const f of filas) {
    const v = monto(f);
    if (v === null || v === undefined) continue;
    const m = moneda(f);
    total[m] = (total[m] ?? 0) + num(v);
  }
  return total;
}

/** `sumarPorMoneda` acumula floats: redondea cada total a centavos. */
export function redondearMontos(m: Montos): Montos {
  return Object.fromEntries(Object.entries(m).map(([c, v]) => [c, Math.round(num(v) * 100) / 100]));
}

/** Suma por moneda y redondea a centavos. */
export function totalPorMoneda<T>(
  filas: T[],
  moneda: (f: T) => string,
  monto: (f: T) => number | string | null | undefined,
): Montos {
  return redondearMontos(sumarPorMoneda(filas, moneda, monto));
}

/**
 * «RD$ 1.2M · US$ 15K»: una moneda por segmento, la por defecto primero. La por defecto sólo
 * sale si tiene datos; sin ninguna moneda con datos, «RD$ 0» en la por defecto.
 */
export function formatMontos(
  m: Montos,
  defecto: string,
  opts: { corto?: boolean; decimales?: number } = {},
): string {
  const { corto = false, decimales = 0 } = opts;
  // El signo va antes del símbolo («−US$ 12,000»), como en el resto del tablero.
  const pinta = (code: string, valor: number) => {
    const abs = Math.abs(valor);
    const cifra = corto && abs !== 0 ? montoCorto(abs) : formatMoney(abs, '', decimales);
    return `${valor < 0 && Number(cifra.replace(/[^\d.]/g, '')) !== 0 ? '−' : ''}${simboloMoneda(code)} ${cifra}`;
  };
  const ordenado = ordenarMontos(m, defecto);
  const partes = Object.entries(ordenado)
    .filter(([, v]) => num(v) !== 0)
    .map(([code, v]) => pinta(code, num(v)));
  return partes.length ? partes.join(' · ') : pinta(defecto, 0);
}
