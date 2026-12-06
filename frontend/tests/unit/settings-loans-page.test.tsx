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

  describe('cómo se aplican los pagos', () => {
    const base = {
      default_interest_rate: 5,
      payment_concept_order: 'late_fee,interest,principal',
      payment_allocation_mode: 'por_cuota',
      payment_excess_mode: 'abono_ultimas',
    };

    async function abrirPagos(extra: Record<string, unknown> = {}) {
      getSettings.mockResolvedValue({ ...base, ...extra });
      montar();
      const usuario = userEvent.setup();
      await usuario.click(await screen.findByRole('tab', { name: /^pagos$/i }));
      await screen.findByText(/cómo se aplican los pagos/i);
      return usuario;
    }

    const orden = () =>
      screen.getAllByTestId('concepto-orden').map((el) => el.textContent?.trim());

    it('muestra los tres conceptos en el orden guardado, con Subir y Bajar por teclado', async () => {
      await abrirPagos();
      expect(orden()).toEqual(['Mora', 'Interés', 'Capital']);
      expect(screen.getByRole('button', { name: 'Subir Mora' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Bajar Capital' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Subir Interés' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Bajar Mora' })).toBeEnabled();
    });

    it('Subir y Bajar reordenan y la frase de ejemplo cambia con el orden', async () => {
      const usuario = await abrirPagos();
      const ejemplo = () => screen.getByTestId('ejemplo-reparto').textContent;
      expect(ejemplo()).toBe(
        'Un pago de RD$ 1,000 con mora pendiente va primero a la mora, luego al interés y luego al capital de la cuota más vieja.',
      );
      await usuario.click(screen.getByRole('button', { name: 'Subir Interés' }));
      expect(orden()).toEqual(['Interés', 'Mora', 'Capital']);
      expect(ejemplo()).toBe(
        'Un pago de RD$ 1,000 con mora pendiente va primero al interés, luego a la mora y luego al capital de la cuota más vieja.',
      );
      await usuario.click(screen.getByRole('button', { name: 'Bajar Mora' }));
      expect(orden()).toEqual(['Interés', 'Capital', 'Mora']);
    });

    it('tras mover, el foco pasa al otro botón del mismo concepto si el pulsado queda desactivado', async () => {
      const usuario = await abrirPagos();
      await usuario.click(screen.getByRole('button', { name: 'Subir Interés' }));
      expect(screen.getByRole('button', { name: 'Subir Interés' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Bajar Interés' })).toHaveFocus();
    });

    it('la frase de ejemplo avisa los cambios a lectores de pantalla', async () => {
      await abrirPagos();
      expect(screen.getByTestId('ejemplo-reparto')).toHaveAttribute('aria-live', 'polite');
    });

    it('usa el diseño nuevo: sección cf-root y ninguna clase slate ni hex fijo', async () => {
      await abrirPagos();
      const seccion = screen.getByRole('region', { name: /cómo se aplican los pagos/i });
      expect(seccion).toHaveClass('cf-root', 'cf-card');
      expect(seccion.innerHTML).not.toMatch(/slate-|#[0-9a-f]{6}/i);
    });

    it('el modo por concepto cambia el texto del radio y la frase de ejemplo', async () => {
      const usuario = await abrirPagos();
      expect(screen.getByRole('radio', { name: /cuota por cuota/i })).toBeChecked();
      await usuario.click(screen.getByRole('radio', { name: /por concepto/i }));
      expect(screen.getByRole('radio', { name: /por concepto/i })).toBeChecked();
      expect(screen.getByRole('radio', { name: /primero toda la mora, luego todo el interés y luego todo el capital/i })).toBeInTheDocument();
      expect(screen.getByTestId('ejemplo-reparto').textContent).toBe(
        'Un pago de RD$ 1,000 con mora pendiente va primero a la mora de las cuotas vencidas y la siguiente, luego a su interés y luego a su capital, de la más vieja a la más nueva.',
      );
    });

    it('ofrece las dos opciones para el sobrante y avisa que no es retroactivo', async () => {
      const usuario = await abrirPagos();
      expect(screen.getByRole('radio', { name: /abono a capital: reduce las últimas cuotas/i })).toBeChecked();
      await usuario.click(screen.getByRole('radio', { name: /adelantar las cuotas siguientes/i }));
      expect(screen.getByRole('radio', { name: /adelantar las cuotas siguientes/i })).toBeChecked();
      expect(
        screen.getByText('El cambio aplica a los pagos que se registren desde ahora; los ya registrados conservan su reparto.'),
      ).toBeInTheDocument();
    });

    it('guardar manda los tres campos', async () => {
      const usuario = await abrirPagos();
      await usuario.click(screen.getByRole('button', { name: 'Subir Interés' }));
      await usuario.click(screen.getByRole('radio', { name: /por concepto/i }));
      await usuario.click(screen.getByRole('radio', { name: /adelantar las cuotas siguientes/i }));
      await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));

      await waitFor(() => expect(updateSettings).toHaveBeenCalled());
      const body = updateSettings.mock.calls[0][0];
      expect(body.payment_concept_order).toBe('interest,late_fee,principal');
      expect(body.payment_allocation_mode).toBe('por_concepto');
      expect(body.payment_excess_mode).toBe('adelantar_cuotas');
    });

    it('sin valores guardados parte de la política por defecto', async () => {
      getSettings.mockResolvedValue({ default_interest_rate: 5 });
      montar();
      const usuario = userEvent.setup();
      await usuario.click(await screen.findByRole('tab', { name: /^pagos$/i }));
      await screen.findByText(/cómo se aplican los pagos/i);
      expect(orden()).toEqual(['Mora', 'Interés', 'Capital']);
      await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));
      await waitFor(() => expect(updateSettings).toHaveBeenCalled());
      const body = updateSettings.mock.calls[0][0];
      expect(body.payment_concept_order).toBe('late_fee,interest,principal');
      expect(body.payment_allocation_mode).toBe('por_cuota');
      expect(body.payment_excess_mode).toBe('abono_ultimas');
      expect(body.early_payoff_min_installments).toBe(6);
    });
  });
  describe('saldo anticipado (pestaña Avanzado)', () => {
    const campo = () => screen.getByRole('spinbutton', { name: /cuotas mínimas al saldar antes del plazo/i });

    async function abrirAvanzado(extra: Record<string, unknown> = {}) {
      getSettings.mockResolvedValue({ default_interest_rate: 5, ...extra });
      montar();
      const usuario = userEvent.setup();
      await usuario.click(await screen.findByRole('tab', { name: /^avanzado$/i }));
      await screen.findByRole('region', { name: /saldo anticipado/i });
      return usuario;
    }

    it('muestra el valor guardado con su ayuda, en el bloque «Saldo anticipado» con clases cf-*', async () => {
      await abrirAvanzado({ early_payoff_min_installments: 4 });
      expect(campo()).toHaveValue(4);
      expect(campo()).toHaveClass('cf-input');
      expect(campo()).toHaveAccessibleDescription(
        'Al saldar antes del plazo, las primeras N cuotas pendientes se cobran completas, con su interés (0 = sólo el capital de las restantes). Va en los contratos que se generen desde ahora con la cláusula de saldo anticipado; cada préstamo cobra lo que dice su contrato, aunque cambies este número después.',
      );
      const bloque = screen.getByRole('region', { name: /saldo anticipado/i });
      expect(bloque).toHaveClass('cf-root');
      expect(bloque).toContainElement(campo());
    });

    it('ya no ofrece «Pago anticipado» ni la penalidad, y no los envía', async () => {
      const usuario = await abrirAvanzado({ allow_early_repayment: true, early_repayment_penalty: 2 });
      expect(screen.queryByText(/permitir pago anticipado/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/penalidad por pago anticipado/i)).not.toBeInTheDocument();
      await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));
      await waitFor(() => expect(updateSettings).toHaveBeenCalled());
      const body = updateSettings.mock.calls[0][0];
      expect(body).not.toHaveProperty('allow_early_repayment');
      expect(body).not.toHaveProperty('early_repayment_penalty');
    });

    it('la pestaña Pagos ya no tiene el campo', async () => {
      getSettings.mockResolvedValue({ default_interest_rate: 5 });
      montar();
      const usuario = userEvent.setup();
      await usuario.click(await screen.findByRole('tab', { name: /^pagos$/i }));
      await screen.findByText(/cómo se aplican los pagos/i);
      expect(screen.queryByRole('spinbutton', { name: /cuotas mínimas/i })).not.toBeInTheDocument();
    });

    it('guardar manda el número, también 0', async () => {
      const usuario = await abrirAvanzado({ early_payoff_min_installments: 6 });
      await usuario.clear(campo());
      await usuario.type(campo(), '0');
      await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));
      await waitFor(() => expect(updateSettings).toHaveBeenCalled());
      expect(updateSettings.mock.calls[0][0].early_payoff_min_installments).toBe(0);
    });

    it('fuera de 0–60 no guarda y lo dice en el campo', async () => {
      const usuario = await abrirAvanzado({ early_payoff_min_installments: 6 });
      await usuario.clear(campo());
      await usuario.type(campo(), '61');
      await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));
      expect(await screen.findByText('Entre 0 y 60 cuotas.')).toBeInTheDocument();
      expect(campo()).toHaveAttribute('aria-invalid', 'true');
      expect(updateSettings).not.toHaveBeenCalled();
    });
  });
});
