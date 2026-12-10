import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getOverdue = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  schedulesAPI: { getOverdueSchedules: (...a: unknown[]) => getOverdue(...a) },
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 9 } }),
}));

import OverduePage from './page';

const cuota = (over: Record<string, unknown>) => ({
  id: 'c', loan: 'l', loan_number: 'LN-1', customer_name: 'X', customer_phone: '8095550000', installment_number: 1,
  due_date: '2026-11-01', currency: 'DOP', total_amount: '1000.00', balance: '1000.00', days_overdue: 5,
  late_fee_amount: '100.00', late_fee_paid: '0.00', late_fee_waived: '0.00', status: 'overdue', ...over,
});

function montar() {
  const router = createMemoryRouter([{ path: '/schedules/overdue', element: <OverduePage /> }], { initialEntries: ['/schedules/overdue'] });
  render(<RouterProvider router={router} />);
}

beforeEach(() => vi.clearAllMocks());

describe('cuotas vencidas: totales por moneda', () => {
  it('el vencido, la mora y la exposición salen por moneda', async () => {
    getOverdue.mockResolvedValue([
      cuota({ id: '1' }),
      cuota({ id: '2', currency: 'USD', balance: '200.00', late_fee_amount: '10.00' }),
    ]);
    montar();
    expect((await screen.findAllByText('RD$ 1,000.00 · US$ 200.00')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('RD$ 100.00 · US$ 10.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('RD$ 1,100.00 · US$ 210.00').length).toBeGreaterThan(0);
  });

  it('con una sola moneda no hay «·»', async () => {
    getOverdue.mockResolvedValue([cuota({ id: '1' }), cuota({ id: '2', balance: '500.00' })]);
    montar();
    expect((await screen.findAllByText('RD$ 1,500.00')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/RD\$ [\d,.]+ · /)).toBeNull();
  });
});
