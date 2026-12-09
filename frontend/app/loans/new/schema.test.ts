import { describe, expect, it } from 'vitest';
import {
  buildLoanPayload,
  emptyDraft,
  monedaDe,
  montoPolitica,
  prefillFromParams,
  simboloDe,
  simboloPorDefecto,
  validateStep,
  type LoanDraft,
  type LoanPolicy,
} from './schema';

/** DOP por defecto sin tope + USD con tope de US$ 5,000. */
const DOP_USD: LoanPolicy = {
  default_currency: 'DOP',
  allow_multiple_currencies: true,
  supported_currencies: ['USD'],
  min_loan_amount: '0',
  max_loan_amount: null,
  currency_limits: { USD: { min_loan_amount: null, max_loan_amount: '5000.00' } },
};

const borrador = (monto: string, moneda: string): LoanDraft => ({ ...emptyDraft('2026-12-09'), loan_type: 'personal', principal_amount: monto, moneda });

describe('préstamo en otra moneda admitida', () => {
  it('el borrador nuevo no trae moneda: vale la por defecto de la política', () => {
    const d = emptyDraft('2026-12-09');
    expect(d.moneda).toBe('');
    expect(monedaDe(d, DOP_USD)).toBe('DOP');
    expect(monedaDe(d, { default_currency: 'USD' })).toBe('USD');
    expect(monedaDe(d, null)).toBe('DOP');
  });

  it('una moneda que la financiera ya no admite vuelve a la por defecto', () => {
    expect(monedaDe(borrador('1', 'USD'), DOP_USD)).toBe('USD');
    expect(monedaDe(borrador('1', 'EUR'), DOP_USD)).toBe('DOP');
    expect(monedaDe(borrador('1', 'USD'), { ...DOP_USD, allow_multiple_currencies: false })).toBe('DOP');
  });

  it('simboloDe sigue la moneda del borrador; simboloPorDefecto la de la financiera', () => {
    expect(simboloDe(borrador('1', 'USD'), DOP_USD)).toBe('US$');
    expect(simboloDe(borrador('1', ''), DOP_USD)).toBe('RD$');
    expect(simboloPorDefecto(DOP_USD)).toBe('RD$');
  });

  it('US$ 6,000 pasa el tope de US$; en RD$ no hay tope', () => {
    expect(validateStep(2, borrador('6000', 'USD'), DOP_USD).principal_amount).toBe('El monto pasa el máximo de la política (US$ 5,000).');
    expect(validateStep(2, borrador('6000', 'DOP'), DOP_USD).principal_amount).toBeUndefined();
    expect(validateStep(2, borrador('4000', 'USD'), DOP_USD).principal_amount).toBeUndefined();
  });

  it('una moneda sin montos guardados no tiene tope', () => {
    const sinMontos = { ...DOP_USD, max_loan_amount: '1000', currency_limits: {} };
    expect(validateStep(2, borrador('6000', 'USD'), sinMontos).principal_amount).toBeUndefined();
  });

  it('montoPolitica dice el tope de la moneda elegida', () => {
    expect(montoPolitica(DOP_USD, 'USD')).toBe('Monto máximo: US$ 5,000');
    expect(montoPolitica(DOP_USD, 'DOP')).toBe('Monto máximo: Sin tope');
  });

  it('el cuerpo del préstamo lleva la moneda del monto y de la cuota', () => {
    const body = buildLoanPayload(borrador('4000', 'USD'), { payment_amount: 401.85, moneda: 'USD' });
    expect(body).toMatchObject({ principal_amount: 4000, principal_amount_currency: 'USD', payment_amount: 401.85, payment_amount_currency: 'USD' });
  });

  it('el prefill de la calculadora trae la moneda', () => {
    const { draft } = prefillFromParams(new URLSearchParams('principal=4000&currency=usd'), emptyDraft('2026-12-09'));
    expect(draft.moneda).toBe('USD');
    expect(prefillFromParams(new URLSearchParams('currency=dólar'), emptyDraft()).draft.moneda).toBe('');
  });
});
