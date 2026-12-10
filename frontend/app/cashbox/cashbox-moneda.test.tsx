import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const createMovement = vi.fn();
vi.mock('@/lib/api/cashbox', () => ({
  cashboxAPI: {
    getRegisters: vi.fn().mockResolvedValue([]),
    getActiveSessions: vi.fn(),
    getSessions: vi.fn().mockResolvedValue([]),
    getSessionSummary: vi.fn(),
    getSessionMovements: vi.fn(),
    createMovement: (...a: unknown[]) => createMovement(...a),
  },
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 9 } }),
}));

import { cashboxAPI } from '@/lib/api/cashbox';
import CashboxPage from './page';

const SESION = {
  id: 's-1', register: 'r-1', register_name: 'Caja 1', cashier: 'u-1', cashier_name: 'Ana', opened_at: '2026-12-09T10:00:00Z',
  currency: 'USD', opening_balance: 100, opening_notes: '', closed_at: null, closing_balance: null, expected_balance: null,
  difference: null, closing_notes: '', status: 'open', status_display: 'Abierta', total_inflows: 50, total_outflows: 0,
  otras_monedas: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(cashboxAPI.getActiveSessions).mockResolvedValue([SESION]);
  vi.mocked(cashboxAPI.getSessionSummary).mockResolvedValue({
    session_id: 's-1', register: 'Caja 1', status: 'open', currency: 'USD', opened_at: SESION.opened_at, closed_at: null, opening_balance: 100,
    total_inflows: 50, total_outflows: 0, expected_balance: 150, closing_balance: null, difference: null,
    inflows_by_category: [], outflows_by_category: [], otras_monedas: {}, movement_count: 1,
  });
  vi.mocked(cashboxAPI.getSessionMovements).mockResolvedValue([
    {
      id: 'm-1', session: 's-1', movement_type: 'inflow', type_display: 'Entrada', category: 'loan_payment', category_display: 'Pago',
      currency: 'USD', amount: 50, description: 'Cuota 1', reference: '', customer_name: 'Manuel', recorded_by_name: 'Ana',
      created_at: '2026-12-09T10:05:00Z',
    },
  ]);
  createMovement.mockResolvedValue({});
});

function montar() {
  const router = createMemoryRouter([{ path: '/cashbox', element: <CashboxPage /> }], { initialEntries: ['/cashbox'] });
  render(<RouterProvider router={router} />);
}

describe('Caja con una sesión en US$', () => {
  it('los montos de la sesión y de sus movimientos se ven en US$', async () => {
    montar();
    const fila = (await screen.findByText('Cuota 1')).closest('tr')!;
    expect(within(fila).getByText(/\+US\$ 50\.00/)).toBeInTheDocument();
    expect(screen.getAllByText('US$ 150.00').length).toBeGreaterThan(0);
    expect(screen.queryByText(/RD\$/)).not.toBeInTheDocument();
  });

  it('el movimiento manual se manda con la moneda de la sesión', async () => {
    const usuario = userEvent.setup();
    montar();
    await usuario.click(await screen.findByRole('button', { name: /registrar entrada/i }));
    expect(screen.getByText('Monto (US$)')).toBeInTheDocument();
    await usuario.type(screen.getByPlaceholderText('0.00'), '25');
    await usuario.type(screen.getByPlaceholderText(/pago cuota/i), 'Ajuste');
    await usuario.click(screen.getByRole('button', { name: /^registrar$/i }));
    await waitFor(() => expect(createMovement).toHaveBeenCalledTimes(1));
    expect(createMovement.mock.calls[0][0]).toMatchObject({ session: 's-1', amount: '25', amount_currency: 'USD' });
  });
});
