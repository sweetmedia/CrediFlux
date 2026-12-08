import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
    refreshTenant: vi.fn().mockResolvedValue(undefined),
  }),
}));
const permisos = vi.hoisted(() => ({ editar: true }));
vi.mock('@/lib/permissions', () => ({
  useCan: () => (code: string) => (code === 'settings.edit' ? permisos.editar : true),
}));

import LoanSettingsPage from '@/app/settings/loans/page';

function montar(entrada = '/settings/loans') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/settings/loans', element: <LoanSettingsPage /> },
      { path: '/settings', element: <p>Índice</p> },
    ],
    { initialEntries: [entrada] },
  );
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const barra = () => screen.queryByRole('region', { name: /cambios sin guardar/i });

beforeEach(() => {
  getSettings.mockReset();
  updateSettings.mockReset();
  updateSettings.mockResolvedValue({});
  permisos.editar = true;
});

describe('política de préstamos (/settings/loans)', () => {
  it('siete secciones numeradas, con 01–03 en el diseño nuevo', async () => {
    getSettings.mockResolvedValue({ default_interest_rate: '5.00' });
    montar();
    for (const [n, titulo] of [
      ['01', 'Valores por defecto'],
      ['02', 'Límites'],
      ['03', 'Mora'],
      ['04', 'Requisitos'],
      ['05', 'Aprobación y desembolso'],
      ['06', 'Pagos'],
      ['07', 'Recordatorios'],
    ]) {
      const sec = await screen.findByRole('region', { name: titulo });
      expect(sec).toHaveClass('cf-sec');
      expect(within(sec).getByText(n)).toHaveClass('cf-sec__eyebrow');
    }
    expect(screen.getByRole('navigation', { name: 'Secciones' })).toBeInTheDocument();
    expect(screen.getByText('Se cobra primero, antes que el interés y el capital de cada cuota.')).toBeInTheDocument();
    for (const t of ['Valores por defecto', 'Límites', 'Mora']) {
      expect(screen.getByRole('region', { name: t }).innerHTML).not.toMatch(/slate-|#[0-9a-f]{6}/i);
    }
  });

  it('el tipo por defecto ofrece «Estudiantil» y no «Educativo»', async () => {
    getSettings.mockResolvedValue({ default_loan_type: 'student' });
    montar();
    const tipo = await screen.findByRole('combobox', { name: 'Tipo de préstamo' });
    expect(tipo).toHaveDisplayValue('Estudiantil');
    expect(within(tipo).queryByText('Educativo')).toBeNull();
  });

  it('las opciones de mora usan las palabras del prototipo', async () => {
    getSettings.mockResolvedValue({ late_fee_type: 'fixed', late_fee_frequency: 'one_time' });
    montar();
    const tipo = await screen.findByRole('combobox', { name: 'Tipo de cargo' });
    expect(tipo).toHaveDisplayValue('Monto fijo por cuota vencida');
    expect(within(tipo).getByText('Porcentaje de la cuota vencida')).toBeInTheDocument();
    expect(within(tipo).getByText('Sin mora')).toBeInTheDocument();
    const aplica = screen.getByRole('combobox', { name: 'Se aplica' });
    expect(aplica).toHaveDisplayValue('Una vez por cuota vencida');
    expect(within(aplica).getByText('Cada mes de atraso')).toBeInTheDocument();
    expect(within(aplica).getByText('Cada día de atraso')).toBeInTheDocument();
  });

  it('sin cambios no hay barra de guardado', async () => {
    getSettings.mockResolvedValue({ default_interest_rate: '5.00', max_interest_rate: '8.00' });
    montar();
    await screen.findByRole('textbox', { name: 'Tasa máxima' });
    expect(barra()).toBeNull();
  });

  it('la barra dice «2 cambios sin guardar · tasa máxima y días de gracia»', async () => {
    getSettings.mockResolvedValue({ max_interest_rate: '5.00', grace_period_days: 5, late_fee_type: 'fixed' });
    montar();
    const u = userEvent.setup();
    const max = await screen.findByRole('textbox', { name: 'Tasa máxima' });
    await u.clear(max);
    await u.type(max, '4.5');
    const gracia = screen.getByRole('textbox', { name: 'Días de gracia' });
    await u.clear(gracia);
    await u.type(gracia, '3');
    const b = barra();
    expect(b).not.toBeNull();
    expect(b).toHaveClass('cf-save-bar');
    expect(within(b!).getByText('2 cambios sin guardar · tasa máxima y días de gracia')).toBeInTheDocument();
    expect(within(b!).getByRole('button', { name: 'Descartar' })).toBeInTheDocument();

    await u.click(within(b!).getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ max_interest_rate: 4.5, grace_period_days: 3 }));
  });

  it('muestra «Antes: 5» bajo días de gracia', async () => {
    getSettings.mockResolvedValue({ grace_period_days: 5, late_fee_type: 'fixed' });
    montar();
    const u = userEvent.setup();
    const gracia = await screen.findByRole('textbox', { name: 'Días de gracia' });
    expect(gracia).toHaveAccessibleDescription('La mora empieza el día siguiente.');
    await u.clear(gracia);
    await u.type(gracia, '3');
    expect(gracia).toHaveAccessibleDescription('Antes: 5 · la mora empieza el día siguiente.');
  });

  it('Descartar vuelve a lo guardado y quita la barra', async () => {
    getSettings.mockResolvedValue({ grace_period_days: 5 });
    montar();
    const u = userEvent.setup();
    const gracia = await screen.findByRole('textbox', { name: 'Días de gracia' });
    await u.clear(gracia);
    await u.type(gracia, '3');
    await u.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(gracia).toHaveValue('5');
    expect(barra()).toBeNull();
  });

  it('un 400 deja el borrador y marca el campo', async () => {
    getSettings.mockResolvedValue({ min_interest_rate: '2.00', max_interest_rate: '5.00' });
    updateSettings.mockRejectedValue({
      response: { status: 400, data: { max_interest_rate: ['La tasa máxima no puede ser menor que la mínima.'] } },
    });
    montar();
    const u = userEvent.setup();
    const max = await screen.findByRole('textbox', { name: 'Tasa máxima' });
    await u.clear(max);
    await u.type(max, '1');
    await u.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('La tasa máxima no puede ser menor que la mínima.')).toBeInTheDocument();
    expect(max).toHaveValue('1');
    expect(max).toHaveAttribute('aria-invalid', 'true');
    expect(barra()).not.toBeNull();
  });

  it('sin settings.edit no hay barra y los campos están deshabilitados', async () => {
    permisos.editar = false;
    getSettings.mockResolvedValue({ default_interest_rate: '5.00', max_interest_rate: '8.00', grace_period_days: 5 });
    montar();
    expect(await screen.findByRole('textbox', { name: 'Tasa máxima' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Días de gracia' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Tipo de préstamo' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Subir Interés' })).toBeDisabled();
    expect(barra()).toBeNull();
    expect(screen.queryByRole('button', { name: /guardar cambios/i })).toBeNull();
  });

  it('no rellena con valores de EE. UU.: min_loan_amount null se ve vacío', async () => {
    getSettings.mockResolvedValue({
      min_loan_amount: null,
      max_loan_term_months: null,
      max_active_loans_per_customer: null,
      enhanced_verification_amount: null,
    });
    montar();
    expect(await screen.findByRole('textbox', { name: 'Monto mínimo' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Plazo máximo' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Préstamos activos por cliente' })).toHaveValue('');
    expect(barra()).toBeNull();
  });

  it('los montos llevan el símbolo de la moneda por defecto', async () => {
    getSettings.mockResolvedValue({ default_currency: 'USD', late_fee_type: 'fixed', min_loan_amount: '100.00' });
    montar();
    const limites = await screen.findByRole('region', { name: 'Límites' });
    expect(within(limites).getAllByText('US$').length).toBeGreaterThan(0);
    const mora = screen.getByRole('region', { name: 'Mora' });
    expect(within(mora).getByText('US$')).toBeInTheDocument();
    expect(limites.textContent + mora.textContent).not.toContain('RD$');
  });

  it('mora en porcentaje muestra «%» y sin mora oculta monto, gracia y frecuencia', async () => {
    getSettings.mockResolvedValue({ late_fee_type: 'percentage', late_fee_percentage: '5.00' });
    montar();
    const u = userEvent.setup();
    expect(await screen.findByRole('textbox', { name: 'Monto' })).toHaveValue('5.00');
    await u.selectOptions(screen.getByRole('combobox', { name: 'Tipo de cargo' }), 'none');
    expect(screen.queryByRole('textbox', { name: 'Monto' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Días de gracia' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Se aplica' })).toBeNull();
  });

  it('al salir con cambios pregunta antes', async () => {
    getSettings.mockResolvedValue({ grace_period_days: 5 });
    montar();
    const u = userEvent.setup();
    const gracia = await screen.findByRole('textbox', { name: 'Días de gracia' });
    await u.clear(gracia);
    await u.type(gracia, '3');
    await u.click(screen.getByRole('link', { name: /configuración/i }));
    expect(await screen.findByRole('alertdialog', { name: 'Tienes cambios sin guardar. ¿Salir sin guardar?' })).toBeInTheDocument();
    expect(screen.queryByText('Índice')).toBeNull();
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

    const max = await screen.findByRole('textbox', { name: 'Tasa máxima' });
    await usuario.clear(max);
    await usuario.clear(screen.getByRole('textbox', { name: 'Tasa mínima' }));
    await usuario.clear(screen.getByRole('textbox', { name: 'Monto máximo' }));
    await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));

    await waitFor(() => expect(updateSettings).toHaveBeenCalled());
    const body = updateSettings.mock.calls[0][0];
    expect(body.max_interest_rate).toBeNull();
    expect(body.min_interest_rate).toBeNull();
    expect(body.max_loan_amount).toBeNull();
    expect(body).not.toHaveProperty('default_interest_rate');
  });

  it('un tope con valor se envía como número y null llega como campo vacío', async () => {
    getSettings.mockResolvedValue({ default_interest_rate: 5, min_interest_rate: null, max_interest_rate: 8, max_loan_amount: null });
    montar();
    const usuario = userEvent.setup();

    expect(await screen.findByRole('textbox', { name: 'Tasa mínima' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Monto máximo' })).toHaveValue('');
    const max = screen.getByRole('textbox', { name: 'Tasa máxima' });
    await usuario.clear(max);
    await usuario.type(max, '7.5');
    await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));

    await waitFor(() => expect(updateSettings).toHaveBeenCalled());
    expect(updateSettings.mock.calls[0][0]).toEqual({ max_interest_rate: 7.5 });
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

    it('sin valores guardados parte de la política por defecto, sin contarlo como cambio', async () => {
      getSettings.mockResolvedValue({ default_interest_rate: 5 });
      montar();
      await screen.findByText(/cómo se aplican los pagos/i);
      expect(orden()).toEqual(['Mora', 'Interés', 'Capital']);
      expect(screen.getByRole('radio', { name: /cuota por cuota/i })).toBeChecked();
      expect(screen.getByRole('radio', { name: /abono a capital: reduce las últimas cuotas/i })).toBeChecked();
      expect(barra()).toBeNull();
    });
  });

  describe('saldo anticipado', () => {
    const campo = () => screen.getByRole('spinbutton', { name: /cuotas mínimas al saldar antes del plazo/i });

    async function abrirSaldo(extra: Record<string, unknown> = {}) {
      getSettings.mockResolvedValue({ default_interest_rate: 5, ...extra });
      montar();
      const usuario = userEvent.setup();
      await screen.findByRole('region', { name: /saldo anticipado/i });
      return usuario;
    }

    it('muestra el valor guardado con su ayuda, en el bloque «Saldo anticipado» con clases cf-*', async () => {
      await abrirSaldo({ early_payoff_min_installments: 4 });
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
      const usuario = await abrirSaldo({ allow_early_repayment: true, early_repayment_penalty: 2, early_payoff_min_installments: 6 });
      expect(screen.queryByText(/permitir pago anticipado/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/penalidad por pago anticipado/i)).not.toBeInTheDocument();
      await usuario.clear(campo());
      await usuario.type(campo(), '4');
      await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));
      await waitFor(() => expect(updateSettings).toHaveBeenCalled());
      const body = updateSettings.mock.calls[0][0];
      expect(body).not.toHaveProperty('allow_early_repayment');
      expect(body).not.toHaveProperty('early_repayment_penalty');
    });

    it('guardar manda el número, también 0', async () => {
      const usuario = await abrirSaldo({ early_payoff_min_installments: 6 });
      await usuario.clear(campo());
      await usuario.type(campo(), '0');
      await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));
      await waitFor(() => expect(updateSettings).toHaveBeenCalled());
      expect(updateSettings.mock.calls[0][0].early_payoff_min_installments).toBe(0);
    });

    it('fuera de 0–60 no guarda y lo dice en el campo', async () => {
      const usuario = await abrirSaldo({ early_payoff_min_installments: 6 });
      await usuario.clear(campo());
      await usuario.type(campo(), '61');
      await usuario.click(screen.getByRole('button', { name: /guardar cambios/i }));
      expect(await screen.findByText('Entre 0 y 60 cuotas.')).toBeInTheDocument();
      expect(campo()).toHaveAttribute('aria-invalid', 'true');
      expect(updateSettings).not.toHaveBeenCalled();
    });
  });
});

describe('secciones 04–07 (requisitos, aprobación, pagos, recordatorios)', () => {
  it('desmarcar todos los métodos de pago avisa «Debe quedar al menos un método» y no deja guardar', async () => {
    getSettings.mockResolvedValue({ default_interest_rate: 5, enable_cash_payments: true, enable_bank_transfer_payments: true, enable_check_payments: true });
    montar();
    const u = userEvent.setup();
    const pagos = await screen.findByRole('region', { name: 'Pagos' });
    expect(within(pagos).queryByText(/debe quedar al menos un método/i)).toBeNull();
    for (const m of ['Efectivo', 'Transferencia', 'Cheque']) await u.click(within(pagos).getByRole('checkbox', { name: m }));
    expect(within(pagos).getByText('Debe quedar al menos un método.')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /guardar cambios/i }));
    expect(updateSettings).not.toHaveBeenCalled();
    await u.click(within(pagos).getByRole('checkbox', { name: 'Tarjeta' }));
    expect(within(pagos).queryByText(/debe quedar al menos un método/i)).toBeNull();
    await u.click(screen.getByRole('button', { name: /guardar cambios/i }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalled());
  });

  it('auto-aprobación muestra el texto vivo con monto y score', async () => {
    getSettings.mockResolvedValue({ enable_auto_approval: true, auto_approval_max_amount: '25000.00', credit_score_for_auto_approval: 700 });
    montar();
    const u = userEvent.setup();
    expect(await screen.findByText('Hasta RD$ 25,000 con score de 700 o más.')).toBeInTheDocument();
    const monto = screen.getByRole('textbox', { name: 'Monto máximo de auto-aprobación' });
    await u.clear(monto);
    await u.type(monto, '30000');
    const score = screen.getByRole('textbox', { name: 'Score para auto-aprobación' });
    await u.clear(score);
    await u.type(score, '650');
    expect(screen.getByText('Hasta RD$ 30,000 con score de 650 o más.')).toBeInTheDocument();
  });

  it('el texto vivo y los montos de 04–05 usan el símbolo de la moneda', async () => {
    getSettings.mockResolvedValue({ default_currency: 'USD', enable_auto_approval: true, auto_approval_max_amount: '500.00', credit_score_for_auto_approval: 700 });
    montar();
    expect(await screen.findByText('Hasta US$ 500 con score de 700 o más.')).toBeInTheDocument();
    const req = screen.getByRole('region', { name: 'Requisitos' });
    expect(within(req).getAllByText('US$').length).toBe(2);
    expect(screen.getByRole('region', { name: 'Pagos' }).textContent).toContain('US$ 1,000');
    expect(screen.getByRole('region', { name: 'Pagos' }).textContent).not.toContain('RD$');
  });

  it('un umbral vacío con su bandera activa dice «Vacío: siempre»', async () => {
    getSettings.mockResolvedValue({ require_guarantor: true, guarantor_required_above: null });
    montar();
    const g = await screen.findByRole('textbox', { name: 'Garante obligatorio desde' });
    expect(g).toHaveValue('');
    expect(g).toHaveAccessibleDescription(/Vacío: siempre/);
    expect(screen.getByRole('textbox', { name: 'Garantía obligatoria desde' })).toHaveAccessibleDescription(/Vacío: siempre/);
  });

  it('cambiar el reparto entra en la barra como «reparto de pagos» y cuenta etiquetas distintas', async () => {
    getSettings.mockResolvedValue({ default_interest_rate: 5 });
    montar();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Subir Interés' }));
    expect(within(barra()!).getByText('1 cambio sin guardar · reparto de pagos')).toBeInTheDocument();
    await u.click(screen.getByRole('radio', { name: /por concepto/i }));
    expect(within(barra()!).getByText('1 cambio sin guardar · reparto de pagos')).toBeInTheDocument();
    await u.click(screen.getByRole('radio', { name: /adelantar las cuotas siguientes/i }));
    expect(within(barra()!).getByText('2 cambios sin guardar · reparto de pagos y sobrante de un pago')).toBeInTheDocument();
  });

  it('secciones 04–07 en sólo lectura sin settings.edit', async () => {
    permisos.editar = false;
    getSettings.mockResolvedValue({ default_interest_rate: 5, require_guarantor: true, enable_auto_approval: true });
    montar();
    await screen.findByRole('region', { name: 'Recordatorios' });
    for (const t of ['Requisitos', 'Aprobación y desembolso', 'Pagos', 'Recordatorios']) {
      const sec = screen.getByRole('region', { name: t });
      const controles = within(sec).queryAllByRole('checkbox').concat(within(sec).queryAllByRole('textbox'), within(sec).queryAllByRole('radio'));
      expect(controles.length).toBeGreaterThan(0);
      for (const c of controles) expect(c).toBeDisabled();
    }
    expect(screen.getByRole('spinbutton', { name: /cuotas mínimas al saldar/i })).toBeDisabled();
    expect(barra()).toBeNull();
  });

  it('los recordatorios guardan canales y días', async () => {
    getSettings.mockResolvedValue({ enable_sms_reminders: false, reminder_days_before: 3 });
    montar();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('checkbox', { name: 'SMS' }));
    const dias = screen.getByRole('textbox', { name: 'Días antes del vencimiento' });
    await u.clear(dias);
    await u.type(dias, '5');
    await u.click(screen.getByRole('button', { name: /guardar cambios/i }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ enable_sms_reminders: true, reminder_days_before: 5 }));
  });

  it('«Revertir un pago» es fijo', async () => {
    getSettings.mockResolvedValue({});
    montar();
    const pagos = await screen.findByRole('region', { name: 'Pagos' });
    expect(within(pagos).getByText('Revertir un pago')).toBeInTheDocument();
    expect(within(pagos).getByText('Siempre con el código del dueño o de un administrador.')).toBeInTheDocument();
    expect(within(pagos).getByText('Fijo')).toBeInTheDocument();
  });

  it('el entero se corta en el punto: teclear «12.5» queda «12»', async () => {
    getSettings.mockResolvedValue({ default_loan_term_months: 24 });
    montar();
    const u = userEvent.setup();
    const plazo = await screen.findByRole('textbox', { name: 'Plazo mínimo' });
    await u.type(plazo, '12.5');
    expect(plazo).toHaveValue('12');
    await u.type(plazo, '{Backspace}7');
    expect(plazo).toHaveValue('17');
  });

  it('el entero se corta en el punto: pegar «12.5» queda «12»', async () => {
    getSettings.mockResolvedValue({ default_loan_term_months: 24 });
    montar();
    const u = userEvent.setup();
    const plazo = await screen.findByRole('textbox', { name: 'Plazo mínimo' });
    await u.click(plazo);
    await u.paste('12.5');
    expect(plazo).toHaveValue('12');
  });

  it('«Antes:» en Límites lleva miles y símbolo en montos y una decimal en tasas', async () => {
    getSettings.mockResolvedValue({ min_loan_amount: '100.00', max_loan_amount: '500000.00', min_interest_rate: '2.00', max_interest_rate: '5.00' });
    montar();
    const u = userEvent.setup();
    const maxMonto = await screen.findByRole('textbox', { name: 'Monto máximo' });
    await u.clear(maxMonto);
    await u.type(maxMonto, '600000');
    expect(maxMonto).toHaveAccessibleDescription('Antes: RD$ 100.00 a RD$ 500,000.00');
    const maxTasa = screen.getByRole('textbox', { name: 'Tasa máxima' });
    await u.clear(maxTasa);
    await u.type(maxTasa, '4.5');
    expect(maxTasa).toHaveAccessibleDescription('Antes: 2.0 a 5.0% · los oficiales no pueden salirse de este rango.');
  });

  it('cambiar el tipo de mora devuelve a lo guardado el monto que queda oculto', async () => {
    getSettings.mockResolvedValue({ late_fee_type: 'fixed', late_fee_fixed_amount: '100.00', late_fee_percentage: '5.00' });
    montar();
    const u = userEvent.setup();
    const monto = await screen.findByRole('textbox', { name: 'Monto' });
    await u.clear(monto);
    await u.type(monto, '200');
    await u.selectOptions(screen.getByRole('combobox', { name: 'Tipo de cargo' }), 'percentage');
    expect(within(barra()!).getByText('1 cambio sin guardar · tipo de cargo')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /guardar cambios/i }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ late_fee_type: 'percentage' }));
  });
});

describe('«Antes:» en Requisitos', () => {
  it('aparece una sola vez', async () => {
    getSettings.mockResolvedValue({ require_guarantor: true, guarantor_required_above: '500.00' });
    montar();
    const u = userEvent.setup();
    const g = await screen.findByRole('textbox', { name: 'Garante obligatorio desde' });
    await u.clear(g);
    await u.type(g, '900');
    expect(g).toHaveAccessibleDescription('Antes: RD$ 500.00 · vacío: siempre.');
    await u.clear(g);
    expect(g).toHaveAccessibleDescription('Antes: RD$ 500.00 · vacío: siempre.');
  });

  it('el aviso de métodos no sale en sólo lectura', async () => {
    permisos.editar = false;
    getSettings.mockResolvedValue({ enable_cash_payments: false, enable_bank_transfer_payments: false, enable_check_payments: false });
    montar();
    await screen.findByRole('region', { name: 'Pagos' });
    expect(screen.queryByText(/debe quedar al menos un método/i)).toBeNull();
  });
});

describe('enlaces a una sección (desde Organización y Canales)', () => {
  it.each([
    ['#recordatorios', 'sl-rec'],
    ['#valores-por-defecto', 'sl-def'],
    ['#sl-mora', 'sl-mora'],
  ])('%s lleva a su sección al cargar', async (hash, id) => {
    const vistos: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      vistos.push(this.id);
    };
    try {
      getSettings.mockResolvedValue({ default_interest_rate: '5.00' });
      montar(`/settings/loans${hash}`);
      await screen.findByRole('region', { name: 'Recordatorios' });
      await waitFor(() => expect(vistos).toEqual([id]));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});
