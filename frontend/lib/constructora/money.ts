/**
 * Dinero del módulo Constructora. Los montos llegan como texto decimal («511.84») y se
 * operan en centavos enteros: nunca `parseFloat` para sumar, porque 0.10 + 0.20 no es 0.30.
 */
import type { Currency } from '@/types/constructora';

const SYMBOLS: Record<Currency, string> = { USD: 'US$', DOP: 'RD$' };

/** «US$» / «RD$». Nunca «USD» suelto en pantalla. */
export function currencySymbol(currency: Currency): string {
  return SYMBOLS[currency];
}

/** Moneda de un proyecto; sin proyecto (o sin dato) se asume RD$. */
export function currencyOf(currency?: Currency | null): Currency {
  return currency === 'USD' ? 'USD' : 'DOP';
}

const DECIMAL = /^(-)?(\d*)(?:\.(\d*))?$/;

/**
 * Texto decimal → centavos enteros (medio hacia arriba si trae más de 2 decimales).
 * Un valor ilegible o vacío es 0.
 */
export function toCents(value: string | number): number {
  const text = (typeof value === 'number' ? value.toFixed(2) : value).trim();
  const match = DECIMAL.exec(text);
  if (!match || (!match[2] && !match[3])) return 0;
  const [, minus, whole = '', frac = ''] = match;
  const digits = (frac + '00').slice(0, 2);
  let cents = Number(whole || '0') * 100 + Number(digits);
  if (frac.length > 2 && Number(frac[2]) >= 5) cents += 1;
  return minus ? -cents : cents;
}

/** Centavos enteros → «511.84» (sin separador de miles). */
export function fromCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Suma de montos de texto, exacta al centavo. */
export function sumAmounts(values: string[]): string {
  return fromCents(values.reduce((total, v) => total + toCents(v), 0));
}

/** «133,894.00»: el monto con miles y dos decimales, sin símbolo (el signo, si es negativo, va delante). */
export function formatAmount(amount: string | number): string {
  const cents = toCents(amount);
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${cents < 0 ? '-' : ''}${whole}.${String(abs % 100).padStart(2, '0')}`;
}

/** «US$ 133,894.00» / «RD$ 32,169.14»; un negativo lleva el signo delante del símbolo. */
export function formatMoneyIn(amount: string | number, currency: Currency): string {
  const text = formatAmount(amount);
  const negative = text.startsWith('-');
  return `${negative ? '-' : ''}${currencySymbol(currency)} ${negative ? text.slice(1) : text}`;
}

/** Tasa con hasta 4 decimales → entero escalado por 10 000 (o null si no es una tasa válida). */
function rateScaled(rate: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{0,4}))?$/.exec(rate.trim());
  if (!match) return null;
  const scaled = BigInt(match[1]) * 10000n + BigInt(((match[2] ?? '') + '0000').slice(0, 4));
  return scaled > 0n ? scaled : null;
}

/**
 * Vista previa del «Equivale a»: US$ → RD$ multiplica por la tasa y RD$ → US$ divide, a
 * centavos y medio hacia arriba (la misma cuenta que el servidor; el monto que vale es el
 * que devuelve él). Con una tasa inválida devuelve '' para que la pantalla no muestre un monto falso.
 */
export function convertPreview(amount: string, from: Currency, to: Currency, rate: string): string {
  const cents = BigInt(toCents(amount));
  if (from === to) return fromCents(Number(cents));
  const scaled = rateScaled(rate);
  if (scaled === null) return '';
  const [num, den] = from === 'USD' ? [cents * scaled, 10000n] : [cents * 10000n, scaled];
  const negative = num < 0n;
  const abs = negative ? -num : num;
  const rounded = (abs * 2n + den) / (den * 2n);
  return fromCents(Number(negative ? -rounded : rounded));
}
