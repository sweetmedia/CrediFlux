import { describe, expect, it } from 'vitest';
import { money } from './format';

describe('money', () => {
  it('antepone el símbolo de la moneda del objeto', () => {
    expect(money(1234.5, 'USD')).toBe('US$ 1,234.50');
    expect(money(1234.5, 'DOP')).toBe('RD$ 1,234.50');
    expect(money('99', 'EUR', 0)).toBe('€ 99');
  });

  it('un código desconocido se muestra tal cual', () => {
    expect(money(10, 'CHF')).toBe('CHF 10.00');
  });
});
