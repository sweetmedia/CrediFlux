import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calculateLoan = vi.hoisted(() => vi.fn());
const policyImpact = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api/loans', () => ({ loansAPI: { calculateLoan, policyImpact } }));

import { RailTipico } from './RailTipico';
import type { Politica } from './useBorradorPolitica';

const base = {
  default_payment_frequency: 'monthly',
  default_loan_term_months: '24',
  default_interest_rate: '2.5',
  min_loan_amount: '1000',
  max_loan_amount: '',
  min_loan_term_months: '1',
  max_loan_term_months: '60',
  min_interest_rate: '',
  max_interest_rate: '',
  require_guarantor: false,
  guarantor_required_above: '',
  grace_period_days: '3',
} as unknown as Politica;

function montar(borrador: Partial<Politica> = {}, original: Partial<Politica> = {}, moneda = 'DOP') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const props = (b: Partial<Politica>, o: Partial<Politica>) => ({
    borrador: { ...base, ...b } as Politica,
    original: { ...base, ...o } as Politica,
    moneda,
  });
  const ui = (b: Partial<Politica>, o: Partial<Politica>) => (
    <QueryClientProvider client={qc}>
      <RailTipico {...props(b, o)} />
    </QueryClientProvider>
  );
  const r = render(ui(borrador, original));
  return { ...r, cambiar: (b: Partial<Politica>, o: Partial<Politica> = original) => r.rerender(ui(b, o)) };
}

const esperar = (ms = 400) => act(async () => { await vi.advanceTimersByTimeAsync(ms); await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  vi.setSystemTime(new Date(2026, 4, 2, 10)); // 2 may 2026: la cuota vence el 15 de junio
  calculateLoan.mockReset().mockResolvedValue({ payment_amount: '4125.50' });
  policyImpact.mockReset().mockResolvedValue({ tasa: 0, monto: 0, plazo: 0 });
});
afterEach(() => vi.useRealTimers());

describe('RailTipico', () => {
  it('calcula la cuota con el borrador', async () => {
    montar({ default_interest_rate: '3' });
    await esperar();
    expect(calculateLoan).toHaveBeenCalledTimes(1);
    expect(calculateLoan.mock.calls[0][0]).toMatchObject({
      principal_amount: '75000',
      interest_rate: '3',
      term: 24,
      payment_frequency: 'monthly',
      amortization_method: 'french',
    });
    expect(screen.getByText('Así queda un préstamo típico')).toBeInTheDocument();
    expect(screen.getByText('RD$ 75,000 · 24 meses · 3% mensual')).toBeInTheDocument();
    expect(screen.getByText('RD$ 4,125.50')).toBeInTheDocument();
  });

  it('usa 5,000 y el símbolo de la moneda en USD, acotado al mínimo', async () => {
    montar({ min_loan_amount: '8000' }, {}, 'USD');
    await esperar();
    expect(calculateLoan.mock.calls[0][0].principal_amount).toBe('8000');
    expect(screen.getByText(/^US\$ 8,000 · 24 meses/)).toBeInTheDocument();
  });

  it('garante hace falta si el monto supera el umbral', async () => {
    const r = montar({ require_guarantor: true, guarantor_required_above: '50000' });
    expect(screen.getByText('Hace falta')).toBeInTheDocument();
    r.cambiar({ require_guarantor: true, guarantor_required_above: '100000' });
    expect(screen.getByText('No hace falta')).toBeInTheDocument();
    r.cambiar({ require_guarantor: false, guarantor_required_above: '50000' });
    expect(screen.getByText('No hace falta')).toBeInTheDocument();
  });

  it('mora desde 19 con gracia 3 y «Antes del cambio · desde 21» con gracia original 5', async () => {
    montar({ grace_period_days: '3' }, { grace_period_days: '5' });
    expect(screen.getByText('Si la cuota vence el 15 jun')).toBeInTheDocument();
    expect(screen.getByText('mora desde 19 jun')).toBeInTheDocument();
    expect(screen.getByText('Antes del cambio')).toBeInTheDocument();
    expect(screen.getByText('desde 21 jun')).toBeInTheDocument();
  });

  it('sin cambio de gracia no hay «Antes del cambio»', () => {
    montar({ grace_period_days: '3' }, { grace_period_days: '3' });
    expect(screen.queryByText('Antes del cambio')).not.toBeInTheDocument();
  });

  it('bajar la tasa máxima muestra el conteo del backend y no se muestra con 0', async () => {
    policyImpact.mockResolvedValue({ tasa: 6, monto: 0, plazo: 0 });
    const r = montar({ max_interest_rate: '4.5' }, { max_interest_rate: '6' });
    await esperar();
    expect(policyImpact).toHaveBeenCalledWith(expect.objectContaining({ currency: 'DOP', max_interest_rate: '4.5' }));
    expect(screen.getByText('Bajar la tasa máxima a 4.5% no toca los 6 préstamos vivos que tienen más.')).toBeInTheDocument();

    policyImpact.mockResolvedValue({ tasa: 0, monto: 0, plazo: 0 });
    r.cambiar({ max_interest_rate: '4' }, { max_interest_rate: '6' });
    await esperar();
    expect(screen.queryByText(/préstamos vivos/)).not.toBeInTheDocument();
  });

  it('con monto y plazo bajados muestra cada línea', async () => {
    policyImpact.mockResolvedValue({ tasa: 0, monto: 2, plazo: 1 });
    montar({ max_loan_amount: '200000', max_loan_term_months: '48' }, { max_loan_amount: '500000', max_loan_term_months: '60' });
    await esperar();
    expect(screen.getByText('Bajar el monto máximo a RD$ 200,000 no toca los 2 préstamos vivos que pasan de RD$ 200,000.')).toBeInTheDocument();
    expect(screen.getByText('Bajar el plazo máximo a 48 meses no toca el préstamo vivo que tiene más de 48 meses.')).toBeInTheDocument();
  });

  it('subir un tope o no cambiar nada no consulta el impacto', async () => {
    montar({ max_interest_rate: '8' }, { max_interest_rate: '6' });
    await esperar();
    expect(policyImpact).not.toHaveBeenCalled();
    expect(screen.queryByText(/préstamos vivos/)).not.toBeInTheDocument();
  });

  it('las llamadas se piden con debounce de 400 ms', async () => {
    const r = montar({ default_interest_rate: '2.5' });
    await esperar(0); // la primera carga no espera
    expect(calculateLoan).toHaveBeenCalledTimes(1);
    calculateLoan.mockClear();
    r.cambiar({ default_interest_rate: '2.6' });
    await esperar(300);
    r.cambiar({ default_interest_rate: '2.7' });
    await esperar(399);
    expect(calculateLoan).not.toHaveBeenCalled();
    await esperar(1);
    expect(calculateLoan).toHaveBeenCalledTimes(1);
    expect(calculateLoan.mock.calls[0][0].interest_rate).toBe('2.7');
  });

  it('más de 600 cuotas no pide la cuota y avisa', async () => {
    montar({ default_payment_frequency: 'daily', default_loan_term_months: '21' });
    await esperar();
    expect(calculateLoan).not.toHaveBeenCalled();
    expect(screen.getByText('Más de 600 cuotas: la calculadora no lo admite.')).toBeInTheDocument();
  });

  it('un error al calcular la cuota o el impacto se avisa', async () => {
    calculateLoan.mockRejectedValue(new Error('x'));
    policyImpact.mockRejectedValue(new Error('x'));
    montar({ max_interest_rate: '4' }, { max_interest_rate: '6' });
    await esperar();
    expect(screen.getByText('No se pudo calcular la cuota.')).toBeInTheDocument();
    expect(screen.getByText('No se pudo calcular el impacto.')).toBeInTheDocument();
  });
});
