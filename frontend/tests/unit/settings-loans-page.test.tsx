import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Radix (Switch) usa ResizeObserver, ausente en jsdom
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const getSettings = vi.fn();
const updateSettings = vi.fn();
vi.mock('@/lib/api/tenants', () => ({
  tenantsAPI: {
    getSettings: (...a: unknown[]) => getSettings(...a),
    updateSettings: (...a: unknown[]) => updateSettings(...a),
  },
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { role: 'owner' },
    tenant: {},
    isAuthenticated: true,
    isLoading: false,
    refreshTenant: vi.fn(),
  }),
}));

import LoanSettingsPage from '@/app/settings/loans/page';

function montar() {
  const router = createMemoryRouter([{ path: '/settings/loans', element: <LoanSettingsPage /> }], {
    initialEntries: ['/settings/loans'],
  });
  render(<RouterProvider router={router} />);
}

describe('política de préstamos (/settings/loans)', () => {
  beforeEach(() => {
    getSettings.mockReset();
    updateSettings.mockReset();
    updateSettings.mockResolvedValue({});
  });

  it('vaciar un tope lo envía como null (sin tope)', async () => {
    getSettings.mockResolvedValue({
      default_interest_rate: 5,
      min_interest_rate: 2,
      max_interest_rate: 8,
      min_loan_amount: 100,
      max_loan_amount: 500000,
    });
    montar();
    const usuario = userEvent.setup();

    const max = await screen.findByLabelText(/tasa máxima/i);
    await usuario.clear(max);
    await usuario.clear(screen.getByLabelText(/tasa mínima/i));
    await usuario.clear(screen.getByLabelText(/monto máximo/i));
    await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));

    await waitFor(() => expect(updateSettings).toHaveBeenCalled());
    const body = updateSettings.mock.calls[0][0];
    expect(body.max_interest_rate).toBeNull();
    expect(body.min_interest_rate).toBeNull();
    expect(body.max_loan_amount).toBeNull();
    expect(body.default_interest_rate).toBe(5);
  });

  it('un tope con valor se envía como número y null llega como campo vacío', async () => {
    getSettings.mockResolvedValue({ default_interest_rate: 5, min_interest_rate: null, max_interest_rate: 8, max_loan_amount: null });
    montar();
    const usuario = userEvent.setup();

    expect(await screen.findByLabelText(/tasa mínima/i)).toHaveValue(null);
    await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));

    await waitFor(() => expect(updateSettings).toHaveBeenCalled());
    const body = updateSettings.mock.calls[0][0];
    expect(body.max_interest_rate).toBe(8);
    expect(body.min_interest_rate).toBeNull();
    expect(body.max_loan_amount).toBeNull();
  });
});
