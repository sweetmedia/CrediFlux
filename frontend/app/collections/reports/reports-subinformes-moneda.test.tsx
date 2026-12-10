import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getPayments = vi.fn();
const getSchedules = vi.fn();
const getOverdue = vi.fn();
const getContacts = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  paymentsAPI: { getPayments: (...a: unknown[]) => getPayments(...a) },
  schedulesAPI: { getSchedules: (...a: unknown[]) => getSchedules(...a), getOverdueSchedules: (...a: unknown[]) => getOverdue(...a) },
  collectionsAPI: {
    getContacts: (...a: unknown[]) => getContacts(...a),
    getPromisesDueToday: vi.fn().mockResolvedValue([]),
    getBrokenPromises: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 7 } }),
}));

import CuotasPage from './cuotas/page';
import PagosPage from './pagos/page';
import CajaBancoPage from './caja-banco/page';
import PromesasPage from './promesas/page';
import VencimientosPage from './vencimientos/page';

function montar(path: string, element: React.ReactElement) {
  const router = createMemoryRouter([{ path, element }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
}

const pago = (over: Record<string, unknown>) => ({
  id: 'p', payment_number: 'PAG-1', loan_number: 'LN-1', customer_name: 'X', payment_date: '2026-11-01', status: 'completed',
  payment_method: 'cash', currency: 'DOP', amount: 100, principal_paid: 80, interest_paid: 15, late_fee_paid: 5, ...over,
});
const cuota = (over: Record<string, unknown>) => ({
  id: 'c', loan_number: 'LN-1', customer_name: 'X', installment_number: 1, due_date: '2026-11-01', currency: 'DOP',
  total_amount: '1000.00', balance: '1000.00', days_overdue: 5, ...over,
});
const pagina = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });

beforeEach(() => {
  vi.clearAllMocks();
  getPayments.mockResolvedValue(pagina([]));
  getSchedules.mockResolvedValue(pagina([]));
  getOverdue.mockResolvedValue([]);
  getContacts.mockResolvedValue(pagina([]));
});

describe('subinformes de cobranza: totales por moneda', () => {
  it('cuotas: balance proyectado y vencido por moneda', async () => {
    getSchedules.mockResolvedValue(pagina([cuota({ id: '1' }), cuota({ id: '2', currency: 'USD', balance: '200.00' })]));
    getOverdue.mockResolvedValue([cuota({ id: '3', balance: '50.00' }), cuota({ id: '4', currency: 'USD', balance: '7.00' })]);
    montar('/r', <CuotasPage />);
    expect(await screen.findByText(/Balance proyectado:/)).toHaveTextContent('RD$ 1,000.00 · US$ 200.00');
    expect(screen.getByText(/Balance vencido:/)).toHaveTextContent('RD$ 50.00 · US$ 7.00');
  });

  it('pagos: lo cobrado por moneda; una sola moneda no lleva «·»', async () => {
    getPayments.mockResolvedValue(pagina([pago({ id: '1' }), pago({ id: '2', currency: 'USD', amount: 40 })]));
    montar('/r', <PagosPage />);
    expect(await screen.findByText('RD$ 100.00 · US$ 40.00')).toBeInTheDocument();
  });

  it('pagos con una sola moneda: sin «·»', async () => {
    getPayments.mockResolvedValue(pagina([pago({ id: '1' }), pago({ id: '2', amount: 50 })]));
    montar('/r', <PagosPage />);
    expect(await screen.findByText('RD$ 150.00')).toBeInTheDocument();
    expect(screen.queryByText(/RD\$ [\d,.]+ · /)).toBeNull();
  });

  it('caja y banco: el efectivo en US$ no se suma al de RD$', async () => {
    getPayments.mockImplementation(async (p: { payment_method: string }) =>
      pagina(p.payment_method === 'cash' ? [pago({ id: '1' }), pago({ id: '2', currency: 'USD', amount: 40 })] : []));
    montar('/r', <CajaBancoPage />);
    expect((await screen.findAllByText('RD$ 100.00 · US$ 40.00')).length).toBeGreaterThan(0);
  });

  it('promesas: monto prometido por moneda', async () => {
    const promesa = (over: Record<string, unknown>) => ({
      id: 'k', loan_number: 'LN-1', customer_name: 'X', outcome: 'promise_to_pay', promise_kept: null, currency: 'DOP',
      promise_amount: 100, contacted_at: '2026-11-01T10:00:00Z', ...over,
    });
    getContacts.mockResolvedValue(pagina([promesa({ id: '1' }), promesa({ id: '2', currency: 'USD', promise_amount: 30 })]));
    montar('/r', <PromesasPage />);
    expect((await screen.findAllByText('RD$ 100.00 · US$ 30.00')).length).toBeGreaterThan(0);
  });

  it('vencimientos: el tramo suma por moneda', async () => {
    getOverdue.mockResolvedValue([cuota({ id: '1', days_overdue: 3 }), cuota({ id: '2', currency: 'USD', balance: '9.00', days_overdue: 4 })]);
    montar('/r', <VencimientosPage />);
    expect((await screen.findAllByText('RD$ 1,000.00 · US$ 9.00')).length).toBeGreaterThan(0);
  });
});
