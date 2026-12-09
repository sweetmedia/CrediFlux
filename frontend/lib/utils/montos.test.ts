import { describe, expect, it } from 'vitest';

import { formatMontos, ordenarMontos, sumarPorMoneda } from './montos';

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
