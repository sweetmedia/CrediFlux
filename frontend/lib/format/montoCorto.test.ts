import { describe, expect, it } from 'vitest';
import { montoCorto } from './montoCorto';

describe('montoCorto', () => {
  it('abrevia millones y miles', () => {
    expect(montoCorto('12450000.00')).toBe('12.45M');
    expect(montoCorto(1840000)).toBe('1.84M');
    expect(montoCorto('284600')).toBe('284.6K');
  });
  it('deja los montos chicos con dos decimales', () => {
    expect(montoCorto('950')).toBe('950.00');
    expect(montoCorto('0')).toBe('0.00');
  });
  it('conserva el signo', () => {
    expect(montoCorto('-284600')).toBe('-284.6K');
  });
  it('redondea antes de elegir el rango', () => {
    expect(montoCorto(999999)).toBe('1M');
    expect(montoCorto(999995)).toBe('1M');
    expect(montoCorto(999949)).toBe('999.9K');
    expect(montoCorto(-999999)).toBe('-1M');
  });
  it('no deja un cero negativo', () => {
    expect(montoCorto(-0.001)).toBe('0.00');
    expect(montoCorto(-0.5)).toBe('-0.50');
  });
});
