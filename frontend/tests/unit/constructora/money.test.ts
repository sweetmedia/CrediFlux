import { describe, expect, it } from 'vitest';
import {
  convertPreview, currencySymbol, formatMoneyIn, fromCents, sumAmounts, toCents,
} from '@/lib/constructora/money';

describe('formatMoneyIn', () => {
  it('lleva el símbolo de la moneda del proyecto', () => {
    expect(formatMoneyIn('133894.00', 'USD')).toBe('US$ 133,894.00');
    expect(formatMoneyIn('32169.14', 'DOP')).toBe('RD$ 32,169.14');
  });

  it('acepta números, redondea a centavos y agrupa miles', () => {
    expect(formatMoneyIn(1000, 'USD')).toBe('US$ 1,000.00');
    expect(formatMoneyIn('0.5', 'DOP')).toBe('RD$ 0.50');
    expect(formatMoneyIn('1234567.891', 'USD')).toBe('US$ 1,234,567.89');
  });

  it('un monto negativo lleva el signo delante del símbolo', () => {
    expect(formatMoneyIn('-511.84', 'USD')).toBe('-US$ 511.84');
  });

  it('un valor ilegible se muestra como cero, no como NaN', () => {
    expect(formatMoneyIn('', 'USD')).toBe('US$ 0.00');
    expect(formatMoneyIn('abc', 'DOP')).toBe('RD$ 0.00');
  });

  it('nunca escribe «USD» suelto', () => {
    expect(currencySymbol('USD')).toBe('US$');
    expect(currencySymbol('DOP')).toBe('RD$');
    expect(formatMoneyIn('1.00', 'USD')).not.toContain('USD');
  });
});

describe('centavos enteros', () => {
  it('toCents y fromCents son inversos exactos', () => {
    expect(toCents('511.84')).toBe(51184);
    expect(toCents('1000')).toBe(100000);
    expect(toCents('0.1')).toBe(10);
    expect(toCents('-5.25')).toBe(-525);
    expect(fromCents(51184)).toBe('511.84');
    expect(fromCents(5)).toBe('0.05');
    expect(fromCents(-525)).toBe('-5.25');
  });

  it('suma sin errores de coma flotante', () => {
    expect(sumAmounts(Array(39).fill('511.84').concat('511.74'))).toBe('20473.50');
    expect(sumAmounts(['0.10', '0.20'])).toBe('0.30');
    expect(sumAmounts([])).toBe('0.00');
  });
});

describe('convertPreview', () => {
  it('RD$ → US$ divide por la tasa y US$ → RD$ multiplica, a centavos', () => {
    expect(convertPreview('32169.14', 'DOP', 'USD', '62.85')).toBe('511.84');
    expect(convertPreview('511.84', 'USD', 'DOP', '62.85')).toBe('32169.14');
  });

  it('redondea medio hacia arriba', () => {
    // 0.01 × 62.5 = 0.625 → 0.63
    expect(convertPreview('0.01', 'USD', 'DOP', '62.5')).toBe('0.63');
  });

  it('misma moneda: el monto tal cual; tasa inválida: vacío', () => {
    expect(convertPreview('100', 'USD', 'USD', '62.85')).toBe('100.00');
    expect(convertPreview('100', 'DOP', 'USD', '0')).toBe('');
    expect(convertPreview('100', 'DOP', 'USD', '')).toBe('');
  });
});
