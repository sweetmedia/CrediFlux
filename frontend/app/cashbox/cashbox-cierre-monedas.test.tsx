import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/cashbox', () => ({
  cashboxAPI: {
    getRegisters: vi.fn().mockResolvedValue([]),
    getActiveSessions: vi.fn(),
    getSessions: vi.fn().mockResolvedValue([]),
    getSessionSummary: vi.fn(),
    getSessionMovements: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 9 } }),
}));

import { cashboxAPI } from '@/lib/api/cashbox';
import CashboxPage from './page';

const SESION = {
  id: 's-1', register: 'r-1', register_name: 'Caja 1', cashier: 'u-1', cashier_name: 'Ana', opened_at: '2026-12-09T10:00:00Z',
  currency: 'DOP', opening_balance: 1000, opening_notes: '', closed_at: null, closing_balance: null, expected_balance: null,
  difference: null, closing_notes: '', status: 'open', status_display: 'Abierta', total_inflows: 500, total_outflows: 0,
  otras_monedas: {},
};

const resumen = (otras_monedas: Record<string, string>) => ({
  session_id: 's-1', register: 'Caja 1', status: 'open', currency: 'DOP', opened_at: SESION.opened_at, closed_at: null,
  opening_balance: 1000, total_inflows: 500, total_outflows: 0, expected_balance: 1500, closing_balance: null, difference: null,
  inflows_by_category: [], outflows_by_category: [], otras_monedas, movement_count: 2,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(cashboxAPI.getActiveSessions).mockResolvedValue([SESION]);
});

async function abrirCierre() {
  const router = createMemoryRouter([{ path: '/cashbox', element: <CashboxPage /> }], { initialEntries: ['/cashbox'] });
  render(<RouterProvider router={router} />);
  await userEvent.setup().click(await screen.findByRole('button', { name: /cerrar caja/i }));
}

describe('cierre de caja con cobros en otra moneda', () => {
  it('avisa de los cobros en US$ y el esperado sólo cuenta RD$', async () => {
    vi.mocked(cashboxAPI.getSessionSummary).mockResolvedValue(resumen({ USD: '100.00' }));
    await abrirCierre();
    expect(screen.getByText('Otras monedas en caja: US$ 100.00 (no cuentan en este cuadre)')).toBeInTheDocument();
    expect(screen.getAllByText('RD$ 1,500.00').length).toBeGreaterThan(0);
  });

  it('muestra el neto en caja de cada otra moneda, también si es negativo', async () => {
    vi.mocked(cashboxAPI.getSessionSummary).mockResolvedValue(resumen({ USD: '70.00', EUR: '-30.00' }));
    await abrirCierre();
    expect(
      screen.getByText('Otras monedas en caja: −€ 30.00 · US$ 70.00 (no cuentan en este cuadre)'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Cobros en otras monedas/)).not.toBeInTheDocument();
  });

  it('una sesión sólo en pesos no muestra aviso', async () => {
    vi.mocked(cashboxAPI.getSessionSummary).mockResolvedValue(resumen({}));
    await abrirCierre();
    expect(screen.queryByText(/otras monedas/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\$ [\d,.]+ · /)).not.toBeInTheDocument();
  });
});
