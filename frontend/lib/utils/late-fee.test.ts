import { describe, expect, it } from 'vitest';

import { moraPendiente } from './late-fee';

describe('moraPendiente', () => {
  it('resta lo pagado y lo condonado', () => {
    expect(moraPendiente({ late_fee_amount: '500.00', late_fee_paid: '100.00', late_fee_waived: '150.00' })).toBe(250);
  });

  it('trabaja en centavos: sin deriva de coma flotante', () => {
    expect(moraPendiente({ late_fee_amount: 0.3, late_fee_paid: 0.1, late_fee_waived: 0.1 })).toBe(0.1);
    expect(moraPendiente({ late_fee_amount: '1000.10', late_fee_paid: '0.00', late_fee_waived: '0.00' })).toBe(1000.1);
  });

  it('una mora condonada por completo no es pendiente', () => {
    expect(moraPendiente({ late_fee_amount: '500.00', late_fee_paid: '0', late_fee_waived: '500.00' })).toBe(0);
  });

  it('nunca es negativa y tolera campos ausentes o inválidos', () => {
    expect(moraPendiente({ late_fee_amount: '100', late_fee_paid: '150' })).toBe(0);
    expect(moraPendiente({})).toBe(0);
    expect(moraPendiente({ late_fee_amount: 'x', late_fee_paid: null, late_fee_waived: undefined })).toBe(0);
    expect(moraPendiente({ late_fee_amount: '200' })).toBe(200);
  });
});
