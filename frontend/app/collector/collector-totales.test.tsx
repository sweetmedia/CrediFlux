import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getOverdue = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  schedulesAPI: { getOverdueSchedules: (...a: unknown[]) => getOverdue(...a) },
  paymentsAPI: {},
  collectionsAPI: {},
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 9 } }),
}));

import CollectorMobilePage from './page';

const cuota = (over: Record<string, unknown>) => ({
  id: 'c', installment_number: 1, due_date: '2026-11-01', total_amount: '1000.00', currency: 'DOP', principal_amount: '800.00',
  interest_amount: '200.00', balance: '1000.00', status: 'overdue', loan: 'l', loan_number: 'LN-1', customer_name: 'Cliente',
  customer_phone: '8095550000', late_fee_amount: '0.00', days_overdue: 4, ...over,
});

function montar() {
  const router = createMemoryRouter([{ path: '/collector', element: <CollectorMobilePage /> }], { initialEntries: ['/collector'] });
  render(<RouterProvider router={router} />);
}

beforeEach(() => vi.clearAllMocks());

describe('cobrador: totales por moneda', () => {
  it('el monto total y la barra inferior suman por moneda', async () => {
    getOverdue.mockResolvedValue([
      cuota({ id: '1', customer_name: 'Ana' }),
      cuota({ id: '2', customer_name: 'Beto', currency: 'USD', balance: '300.00' }),
    ]);
    montar();
    await screen.findByText('Ana');
    // Cabecera «Monto Total» y barra flotante.
    expect(screen.getAllByText('RD$ 1,000.00 · US$ 300.00').length).toBe(2);
  });

  it('con una sola moneda no hay «·»', async () => {
    getOverdue.mockResolvedValue([cuota({ id: '1', customer_name: 'Ana' }), cuota({ id: '2', customer_name: 'Beto', balance: '500.00' })]);
    montar();
    await screen.findByText('Ana');
    expect(screen.getAllByText('RD$ 1,500.00').length).toBe(2);
    expect(screen.queryByText(/RD\$ [\d,.]+ · /)).toBeNull();
  });
});
