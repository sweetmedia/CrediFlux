import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/loans', () => ({
  schedulesAPI: {
    getOverdueSchedules: vi.fn().mockResolvedValue([
      { id: '1', currency: 'DOP', balance: '1000.00', late_fee_amount: '100.00', late_fee_paid: '0', late_fee_waived: '0' },
      { id: '2', currency: 'USD', balance: '200.00', late_fee_amount: '10.00', late_fee_paid: '0', late_fee_waived: '0' },
    ]),
  },
  collectionsAPI: {
    getPendingReminders: vi.fn().mockResolvedValue([]),
    getPromisesDueToday: vi.fn().mockResolvedValue([]),
    getBrokenPromises: vi.fn().mockResolvedValue([]),
    getRequiringEscalation: vi.fn().mockResolvedValue([]),
    getContactsByCollector: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 7 } }),
}));

import CollectionsDashboardPage from './page';

describe('mesa de cobranza: totales por moneda', () => {
  it('la exposición y la mora salen por moneda', async () => {
    const router = createMemoryRouter([{ path: '/collections', element: <CollectionsDashboardPage /> }], { initialEntries: ['/collections'] });
    render(<RouterProvider router={router} />);
    expect((await screen.findAllByText('RD$ 1,000.00 · US$ 200.00')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('RD$ 100.00 · US$ 10.00').length).toBeGreaterThan(0);
  });
});
