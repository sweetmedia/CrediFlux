import { describe, expect, it } from 'vitest';
import { kpiMontos, resumenCartera } from './resumen';
import type { CustomerLoan } from './tabs';

const prestamo = (over: Partial<CustomerLoan>): CustomerLoan =>
  ({
    id: 'l', currency: 'DOP', status: 'active', outstanding_balance: 0, total_paid: 0, payment_amount: 0, next_payment_date: null,
    ...over,
  }) as unknown as CustomerLoan;

describe('resumenCartera', () => {
  it('suma exposición y pagado por moneda sin mezclarlas', () => {
    const r = resumenCartera([
      prestamo({ id: '1', outstanding_balance: 1000.1, total_paid: 200 }),
      prestamo({ id: '2', outstanding_balance: 2000.2, total_paid: 50 }),
      prestamo({ id: '3', currency: 'USD', outstanding_balance: 500, total_paid: 100 }),
      prestamo({ id: '4', currency: 'USD', status: 'paid_off', outstanding_balance: 999, total_paid: 400 }),
    ]);
    expect(r.exposicion).toEqual({ DOP: 3000.3, USD: 500 });
    expect(r.pagado).toEqual({ DOP: 250, USD: 500 });
  });

  it('sin préstamos abiertos no hay monedas', () => {
    expect(resumenCartera([]).exposicion).toEqual({});
  });
});

describe('kpiMontos', () => {
  it('una moneda: símbolo aparte y cifra', () => {
    expect(kpiMontos({ DOP: 50000 }, 'DOP')).toEqual({ currency: 'RD$', value: '50,000' });
  });
  it('sólo USD aunque la por defecto sea DOP: «US$», sin «RD$ 0»', () => {
    expect(kpiMontos({ USD: 8000 }, 'DOP')).toEqual({ currency: 'US$', value: '8,000' });
  });
  it('varias monedas: «RD$ … · US$ …» sin símbolo aparte', () => {
    expect(kpiMontos({ DOP: 50000, USD: 8000 }, 'DOP')).toEqual({ value: 'RD$ 50,000 · US$ 8,000' });
  });
  it('vacío: cero en la moneda por defecto', () => {
    expect(kpiMontos({}, 'DOP')).toEqual({ currency: 'RD$', value: '0' });
  });
});
