import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/loans', () => ({
  schedulesAPI: {
    getOverdueSchedules: vi.fn().mockResolvedValue([
      {
        id: 'sc-1', installment_number: 3, due_date: '2026-11-01', total_amount: '1000.00', currency: 'USD', principal_amount: '800.00',
        interest_amount: '200.00', balance: '1000.00', status: 'overdue', loan: 'l-1', loan_number: 'LN-USD',
        customer_name: 'Manuel Jiménez', customer_phone: '8095550000', late_fee_amount: '0.00',
      },
      {
        id: 'sc-2', installment_number: 1, due_date: '2026-11-02', total_amount: '500.00', principal_amount: '400.00',
        interest_amount: '100.00', balance: '500.00', status: 'overdue', loan: 'l-2', loan_number: 'LN-SIN',
        customer_name: 'Rosa Sin Moneda', customer_phone: '8095550001', late_fee_amount: '0.00',
      },
    ]),
  },
  paymentsAPI: {},
  collectionsAPI: {},
}));
vi.mock('@/lib/contexts/ConfigContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contexts/ConfigContext')>()),
  useConfig: () => ({ config: { currency: 'EUR', currency_symbol: '€', decimal_places: 2, company_name: 'F' }, isLoading: false }),
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 9 } }),
}));

import CollectorMobilePage from './page';

describe('Cobrador', () => {
  it('la cuota vencida de un préstamo en US$ se ve en US$ (no en la moneda por defecto)', async () => {
    const router = createMemoryRouter([{ path: '/collector', element: <CollectorMobilePage /> }], { initialEntries: ['/collector'] });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText('Manuel Jiménez')).toBeInTheDocument();
    expect(screen.getAllByText(/US\$ 1,000\.00/).length).toBeGreaterThan(0);
  });

  it('una cuota sin moneda se ve en la moneda por defecto de la financiera, no en RD$', async () => {
    const router = createMemoryRouter([{ path: '/collector', element: <CollectorMobilePage /> }], { initialEntries: ['/collector'] });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText('Rosa Sin Moneda')).toBeInTheDocument();
    expect(screen.getAllByText(/€ 500\.00/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/RD\$ 500\.00/)).toBeNull();
  });
});
