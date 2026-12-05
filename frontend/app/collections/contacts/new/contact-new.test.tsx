import { render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getLoan = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: { getLoan: (...a: unknown[]) => getLoan(...a), getLoans: vi.fn() },
  collectionsAPI: { createContact: vi.fn() },
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 9 } }),
}));

import NewCollectionContactPage from './page';

function montar(url: string) {
  const router = createMemoryRouter([{ path: '/collections/contacts/new', element: <NewCollectionContactPage /> }], {
    initialEntries: [url],
  });
  render(<RouterProvider router={router} />);
}

beforeEach(() => getLoan.mockReset());

describe('Registrar gestión', () => {
  it('con ?loan= preselecciona el préstamo', async () => {
    getLoan.mockResolvedValue({
      id: 'abc',
      loan_number: 'LN-2025-0072',
      customer: 'cus-1',
      customer_name: 'Manuel Jiménez',
      outstanding_balance: '18450.00',
    });
    montar('/collections/contacts/new?loan=abc');
    expect((await screen.findAllByText('#LN-2025-0072')).length).toBeGreaterThan(0);
    expect(getLoan).toHaveBeenCalledWith('abc');
    expect(screen.getByLabelText('Buscar préstamo / cliente')).toHaveValue('LN-2025-0072 - Manuel Jiménez');
  });

  it('sin ?loan= no pide ningún préstamo', async () => {
    montar('/collections/contacts/new');
    await waitFor(() => expect(screen.getByLabelText('Buscar préstamo / cliente')).toHaveValue(''));
    expect(getLoan).not.toHaveBeenCalled();
  });
});
