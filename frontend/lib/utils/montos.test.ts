import { describe, expect, it } from 'vitest';

import { formatMontos, monedaConDatos, ordenarMontos, sumarPorMoneda } from './montos';

describe('formatMontos', () => {
  it('abrevia y une las monedas con «·», la por defecto primero', () => {
    expect(formatMontos({ USD: '15000', DOP: '1200000' }, 'DOP', { corto: true })).toBe('RD$ 1.2M · US$ 15K');
  });

  it('sin datos pinta cero en la moneda por defecto', () => {
    expect(formatMontos({}, 'DOP')).toBe('RD$ 0');
    expect(formatMontos({}, 'USD')).toBe('US$ 0');
    expect(formatMontos({}, 'DOP', { corto: true })).toBe('RD$ 0');
  });

  it('la moneda por defecto sólo aparece si tiene datos', () => {
    expect(formatMontos({ USD: '5' }, 'DOP')).toBe('US$ 5');
    expect(formatMontos({ DOP: '0.00', USD: '5' }, 'DOP')).toBe('US$ 5');
  });

  it('una sola moneda sale sin «·»', () => {
    expect(formatMontos({ DOP: '1234' }, 'DOP')).toBe('RD$ 1,234');
  });

  it('respeta los decimales pedidos', () => {
    expect(formatMontos({ DOP: '1234.5', USD: '2' }, 'DOP', { decimales: 2 })).toBe('RD$ 1,234.50 · US$ 2.00');
  });

  it('acepta números y símbolos de otras monedas', () => {
    expect(formatMontos({ EUR: 10, CHF: 3 }, 'DOP')).toBe('CHF 3 · € 10');
  });
});

describe('ordenarMontos', () => {
  it('pone la por defecto primero y el resto por código', () => {
    expect(Object.keys(ordenarMontos({ USD: 1, EUR: 2, DOP: 3 }, 'DOP'))).toEqual(['DOP', 'EUR', 'USD']);
    expect(Object.keys(ordenarMontos({ DOP: 1, USD: 2 }, 'USD'))).toEqual(['USD', 'DOP']);
  });
});

describe('sumarPorMoneda', () => {
  const filas = [
    { m: 'USD', v: '10.5' },
    { m: 'DOP', v: 100 },
    { m: 'USD', v: 4.5 },
    { m: 'DOP', v: null },
    { m: 'EUR', v: undefined },
  ];

  it('suma por moneda en orden de primera aparición y se salta los vacíos', () => {
    const r = sumarPorMoneda(filas, (f) => f.m, (f) => f.v);
    expect(r).toEqual({ USD: 15, DOP: 100 });
    expect(Object.keys(r)).toEqual(['USD', 'DOP']);
  });

  it('sin filas devuelve {}', () => {
    expect(sumarPorMoneda([], () => 'DOP', () => 1)).toEqual({});
  });
});

describe('montos negativos (neto de recaudado vs desembolsado)', () => {
  it('formatMontos conserva el signo y no descarta un total negativo', () => {
    expect(formatMontos({ DOP: '-4000.00' }, 'DOP')).toBe('−RD$ 4,000');
    expect(formatMontos({ USD: -12000 }, 'DOP', { decimales: 2 })).toBe('−US$ 12,000.00');
  });

  it('abreviado también lleva el signo', () => {
    expect(formatMontos({ DOP: '-4000.00' }, 'DOP', { corto: true })).toBe('−RD$ 4K');
    expect(formatMontos({ DOP: -1_500_000 }, 'DOP', { corto: true })).toBe('−RD$ 1.5M');
  });

  it('un negativo en una moneda no se mezcla con el positivo de otra', () => {
    expect(formatMontos({ DOP: '2500.00', USD: '-300.00' }, 'DOP')).toBe('RD$ 2,500 · −US$ 300');
  });
});

describe('monedaConDatos', () => {
  it('la por defecto si tiene datos; si no, la primera por código que los tenga; sin datos, la por defecto', () => {
    expect(monedaConDatos([{ DOP: '1', USD: '2' }], 'DOP')).toBe('DOP');
    expect(monedaConDatos([{ USD: '5' }, { EUR: '3' }], 'DOP')).toBe('EUR');
    expect(monedaConDatos([{ DOP: '0', USD: '5' }], 'DOP')).toBe('USD');
    expect(monedaConDatos([{}, {}], 'DOP')).toBe('DOP');
  });
});
