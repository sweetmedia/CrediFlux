import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const getSettings = vi.hoisted(() => vi.fn());
const updateSettings = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api/tenants', () => ({ tenantsAPI: { getSettings, updateSettings } }));
vi.mock('@/lib/api/loans', () => ({
  loansAPI: {
    calculateLoan: vi.fn().mockResolvedValue({ payment_amount: '100.00' }),
    policyImpact: vi.fn().mockResolvedValue({ tasa: 0, monto: 0, plazo: 0 }),
  },
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'owner' }, tenant: {}, isAuthenticated: true, isLoading: false, refreshTenant: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));

import LoanSettingsPage from './page';

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/settings/loans', element: <LoanSettingsPage /> }], { initialEntries: ['/settings/loans'] });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const barra = () => screen.queryByRole('region', { name: /cambios sin guardar/i });
const guardar = (u: ReturnType<typeof userEvent.setup>) => u.click(within(barra()!).getByRole('button', { name: 'Guardar cambios' }));
const segmentado = (region: HTMLElement) => within(region).queryByRole('radiogroup', { name: 'Moneda de los montos' });

const BASE = {
  default_currency: 'DOP',
  allow_multiple_currencies: false,
  supported_currencies: [],
  currency_limits: {},
  min_loan_amount: '1000.00',
  max_loan_amount: '500000.00',
  default_grace_period_days: 0,
};

beforeEach(() => {
  getSettings.mockReset();
  updateSettings.mockReset().mockResolvedValue({});
});

describe('políticas multimoneda', () => {
  it('con una sola moneda no hay segmentado', async () => {
    getSettings.mockResolvedValue({ ...BASE, late_fee_type: 'fixed' });
    montar();
    const limites = await screen.findByRole('region', { name: 'Límites' });
    expect(segmentado(limites)).toBeNull();
    expect(screen.queryAllByRole('radiogroup', { name: 'Moneda de los montos' })).toHaveLength(0);
    expect(screen.getByRole('combobox', { name: 'Moneda por defecto' })).toHaveDisplayValue('Peso dominicano (RD$)');
  });

  it('al admitir US$ aparece el segmentado y el monto máximo en US$ escribe currency_limits.USD.max_loan_amount', async () => {
    getSettings.mockResolvedValue(BASE);
    montar();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('checkbox', { name: 'Permitir préstamos en otras monedas' }));
    await u.click(screen.getByRole('checkbox', { name: 'Dólar estadounidense (US$)' }));

    const limites = screen.getByRole('region', { name: 'Límites' });
    const seg = segmentado(limites)!;
    expect(within(seg).getAllByRole('radio').map((r) => r.textContent)).toEqual(['RD$', 'US$']);
    await u.click(within(seg).getByRole('radio', { name: 'US$' }));
    const max = within(limites).getByRole('textbox', { name: 'Monto máximo' });
    expect(max).toHaveValue('');
    await u.type(max, '5000');
    await guardar(u);

    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith({
      allow_multiple_currencies: true,
      supported_currencies: ['USD'],
      currency_limits: {
        USD: {
          min_loan_amount: null,
          max_loan_amount: '5000.00',
          guarantor_required_above: null,
          collateral_required_above: null,
          auto_approval_max_amount: null,
          enhanced_verification_amount: null,
          late_fee_fixed_amount: null,
        },
      },
    });
  });

  it('la barra dice «monto máximo (US$)»', async () => {
    getSettings.mockResolvedValue({
      ...BASE,
      allow_multiple_currencies: true,
      supported_currencies: ['USD'],
      currency_limits: { USD: { min_loan_amount: '50.00', max_loan_amount: '1000.00' } },
    });
    montar();
    const u = userEvent.setup();
    const limites = await screen.findByRole('region', { name: 'Límites' });
    await u.click(within(segmentado(limites)!).getByRole('radio', { name: 'US$' }));
    const max = within(limites).getByRole('textbox', { name: 'Monto máximo' });
    expect(max).toHaveValue('1,000.00');
    await u.clear(max);
    await u.type(max, '2000');
    expect(within(barra()!).getByText('1 cambio sin guardar · monto máximo (US$)')).toBeInTheDocument();
    // En RD$ el monto máximo sigue siendo el de siempre.
    await u.click(within(segmentado(limites)!).getByRole('radio', { name: 'RD$' }));
    expect(within(limites).getByRole('textbox', { name: 'Monto máximo' })).toHaveValue('500,000.00');
  });

  it('cambiar la moneda por defecto pide confirmación', async () => {
    getSettings.mockResolvedValue(BASE);
    montar();
    const u = userEvent.setup();
    const moneda = await screen.findByRole('combobox', { name: 'Moneda por defecto' });
    await u.selectOptions(moneda, 'USD');
    const pregunta = 'Los montos de RD$ se guardan aparte y los préstamos que ya existen no cambian. ¿Cambiar la moneda por defecto a US$? Para seguir prestando en RD$, márcala en «Permitir préstamos en otras monedas».';
    const dialogo = await screen.findByRole('alertdialog', { name: pregunta });
    await u.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));
    expect(moneda).toHaveDisplayValue('Peso dominicano (RD$)');
    expect(barra()).toBeNull();

    await u.selectOptions(moneda, 'USD');
    await u.click(within(await screen.findByRole('alertdialog', { name: pregunta })).getByRole('button', { name: 'Cambiar la moneda' }));
    expect(moneda).toHaveDisplayValue('Dólar estadounidense (US$)');
    expect(within(barra()!).getByText('1 cambio sin guardar · moneda por defecto')).toBeInTheDocument();
    await u.type(screen.getByRole('textbox', { name: 'Monto mínimo' }), '10');
    await guardar(u);
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings.mock.calls[0][0]).toMatchObject({ default_currency: 'USD', min_loan_amount: 10, max_loan_amount: null });
  });

  it('el error de mora sin monto en US$ cambia el segmentado a US$', async () => {
    getSettings.mockResolvedValue({
      ...BASE,
      late_fee_type: 'fixed',
      late_fee_fixed_amount: '100.00',
      allow_multiple_currencies: true,
      supported_currencies: ['USD'],
      currency_limits: { USD: { min_loan_amount: '50.00', max_loan_amount: '1000.00' } },
    });
    updateSettings.mockRejectedValue({ response: { status: 400, data: { currency_limits: ['Falta el monto de mora en US$.'] } } });
    montar();
    const u = userEvent.setup();
    const mora = await screen.findByRole('region', { name: 'Mora' });
    expect(within(segmentado(mora)!).getByRole('radio', { name: 'RD$' })).toHaveAttribute('aria-checked', 'true');
    const tasa = screen.getByRole('textbox', { name: 'Tasa de interés' });
    await u.type(tasa, '3');
    await guardar(u);

    await waitFor(() => expect(within(segmentado(mora)!).getByRole('radio', { name: 'US$' })).toHaveAttribute('aria-checked', 'true'));
    expect(within(mora).getByText('Falta el monto de mora en US$.')).toBeInTheDocument();
    expect(within(mora).getByRole('textbox', { name: 'Monto' })).toHaveAttribute('aria-invalid', 'true');
  });

  it('gracia antes del primer pago fuera de 0–90 avisa', async () => {
    getSettings.mockResolvedValue(BASE);
    montar();
    const u = userEvent.setup();
    const gracia = await screen.findByRole('textbox', { name: 'Gracia antes del primer pago' });
    expect(gracia).toHaveAccessibleDescription('Días que se suman a la fecha del primer pago. No es la gracia de la mora.');
    await u.clear(gracia);
    await u.type(gracia, '91');
    expect(within(barra()!).getByText('1 cambio sin guardar · gracia antes del primer pago')).toBeInTheDocument();
    await guardar(u);
    expect(await screen.findByText('Entre 0 y 90 días.')).toBeInTheDocument();
    expect(updateSettings).not.toHaveBeenCalled();

    await u.clear(gracia);
    await u.type(gracia, '10');
    await guardar(u);
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ default_grace_period_days: 10 }));
  });
});
