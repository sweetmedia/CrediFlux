import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getLoans = vi.fn();
const getLoan = vi.fn();
const getSchedule = vi.fn();
const preview = vi.fn();
const createPayment = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: {
    getLoans: (...a: unknown[]) => getLoans(...a),
    getLoan: (...a: unknown[]) => getLoan(...a),
  },
  schedulesAPI: { getSchedule: (...a: unknown[]) => getSchedule(...a) },
  paymentsAPI: {
    preview: (...a: unknown[]) => preview(...a),
    createPayment: (...a: unknown[]) => createPayment(...a),
  },
}));

const getActiveSessions = vi.fn();
vi.mock('@/lib/api/cashbox', () => ({
  cashboxAPI: { getActiveSessions: (...a: unknown[]) => getActiveSessions(...a) },
}));

const sesion = vi.hoisted(() => ({ user: { id: 7 } as Record<string, unknown> }));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: sesion.user, tenant: { id: 3 } }),
}));

const getProviderConfig = vi.fn();
vi.mock('@/lib/api/billing', () => ({
  billingAPI: { getProviderConfig: (...a: unknown[]) => getProviderConfig(...a) },
}));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

import NewPaymentPage from '@/app/payments/new/page';

const LOAN = {
  id: 'l-1',
  loan_number: 'LN-2025-0089',
  customer: 'c-1',
  customer_name: 'Carlos Díaz',
  customer_id_number: '001-9876543-2',
  customer_details: { id: 'c-1', full_name: 'Carlos Díaz', phone: '+18095550089', id_number: '001-9876543-2' },
  interest_rate: '3.00',
  interest_type: 'flat',
  payment_amount: '5100.00',
  outstanding_balance: '37500.00',
  total_installments: 12,
  status: 'active',
  in_arrears: true,
  days_overdue: 54,
};

const POLITICA = { orden: ['late_fee', 'interest', 'principal'], modo: 'por_cuota', sobrante: 'abono_ultimas' };

const cuota = (numero: number, vence: string, mora: string, vencida: boolean, dias: number) => ({
  schedule_id: `s-${numero}`,
  numero,
  vence,
  mora,
  interes: '1350.00',
  capital: '3750.00',
  debe: (Number(mora) + 5100).toFixed(2),
  vencida,
  dias_atraso: dias,
});

function respuesta(body: { amount?: string | null }, politica = POLITICA, saldarMinimo = 0) {
  const monto = body.amount ? Number(body.amount) : 0;
  const excede = monto > 42550;
  return {
    cuotas: [
      cuota(3, '2026-02-15', '500.00', true, 54),
      cuota(4, '2026-03-15', '500.00', true, 26),
      cuota(5, '2026-04-15', '0.00', false, 0),
      cuota(6, '2026-05-15', '0.00', false, 0),
    ],
    atajos: { al_dia: '11200.00', cuota_mas_vieja: '5600.00', saldar: '42550.00' },
    saldar_minimo_cuotas: saldarMinimo,
    reparto:
      monto && !excede
        ? {
            lineas: [
              { schedule_id: 's-3', numero: 3, tipo: 'cuota', mora: '500.00', interes: '1350.00', capital: '3750.00', interes_condonado: '0.00', completa: true, falta: '0.00' },
              { schedule_id: 's-4', numero: 4, tipo: 'cuota', mora: '500.00', interes: '1350.00', capital: '0.00', interes_condonado: '0.00', completa: false, falta: '3750.00' },
              { schedule_id: 's-12', numero: 12, tipo: 'abono', mora: '0.00', interes: '0.00', capital: '1000.00', interes_condonado: '0.00', completa: false, falta: '2750.00' },
            ],
            total: monto.toFixed(2),
          }
        : null,
    error: excede ? 'El monto supera lo que se debe para saldar: RD$ 42,550.00.' : null,
    despues: { balance_capital: '32750.00', vencido_pendiente: '3750.00', pagadas: 3, parcial: 4, al_dia: false },
    mora_regla: { tipo: 'fixed', monto: '500.00', porcentaje: null, frecuencia: 'one_time', dias_gracia: 5 },
    politica,
  };
}

function montar(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/payments/new', element: <NewPaymentPage /> },
      { path: '/payments/:id', element: <p>detalle del pago</p> },
      { path: '/payments', element: <p>lista de pagos</p> },
      { path: '/loans/:id', element: <p>ficha del préstamo</p> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const montoInput = () => screen.getByLabelText('Monto recibido') as HTMLInputElement;

async function conPrestamo() {
  const user = userEvent.setup();
  const router = montar('/payments/new?loan=l-1');
  await screen.findByText('Carlos Díaz');
  await waitFor(() => expect(preview).toHaveBeenCalled());
  return { user, router };
}

beforeEach(() => {
  vi.clearAllMocks();
  sesion.user = { id: 7 };
  getProviderConfig.mockResolvedValue({ ecf_auto_emision: true });
  getLoan.mockImplementation(async (id: string) => ({ ...LOAN, id }));
  getLoans.mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
  getActiveSessions.mockResolvedValue([]);
  preview.mockImplementation(async (body: { amount?: string | null }) => respuesta(body));
  createPayment.mockResolvedValue({ id: 'p-9', payment_number: 'RC-04418' });
});

describe('Registrar pago', () => {
  it('?loan=<id> precarga el préstamo y pide la vista previa con la fecha del formulario', async () => {
    await conPrestamo();
    expect(getLoan).toHaveBeenCalledWith('l-1');
    expect(screen.getByText(/LN-2025-0089/)).toBeInTheDocument();
    const body = preview.mock.calls.at(-1)![0];
    expect(body.loan).toBe('l-1');
    expect(body.payment_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // Cuotas a cubrir: las vencidas + la siguiente (no la 6).
    const tabla = screen.getByRole('table');
    expect(within(tabla).getAllByRole('row')).toHaveLength(4);
    expect(screen.getByText(/Mora de RD\$ 500\.00 por cuota vencida después de 5 días de gracia/)).toBeInTheDocument();
  });

  it('un préstamo en USD pone «US$» en el prefijo del monto y en el botón', async () => {
    getLoan.mockImplementation(async (id: string) => ({ ...LOAN, id, currency: 'USD' }));
    const { user } = await conPrestamo();
    expect(document.querySelector('.cf-prefix')).toHaveTextContent('US$');
    await user.type(montoInput(), '8000');
    expect(await screen.findByRole('button', { name: 'Registrar US$ 8,000.00' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/RD\$/);
  });

  it('sin préstamo elegido el prefijo es el de la moneda por defecto de la financiera', async () => {
    montar('/payments/new');
    expect(montoInput().closest('.cf-input-group')!.querySelector('.cf-prefix')).toHaveTextContent('RD$');
  });

  it('?schedule=<id> precarga el préstamo de esa cuota', async () => {
    getSchedule.mockResolvedValue({ id: 's-3', loan: 'l-1' });
    montar('/payments/new?schedule=s-3');
    await screen.findByText('Carlos Díaz');
    expect(getSchedule).toHaveBeenCalledWith('s-3');
    expect(getLoan).toHaveBeenCalledWith('l-1');
  });

  it('busca préstamos en el servidor (activos) y no filtra en el navegador', async () => {
    getLoans.mockResolvedValue({
      count: 1,
      next: null,
      previous: null,
      results: [{ ...LOAN, id: 'l-2', loan_number: 'LN-2025-0187', customer_name: 'Ramona Cruz', customer_id_number: '402-0000000-1' }],
    });
    const user = userEvent.setup();
    montar('/payments/new');
    await user.type(screen.getByLabelText('Buscar por número, cliente o cédula'), '002123');
    await waitFor(() => expect(getLoans).toHaveBeenCalledWith(expect.objectContaining({ search: '002123', status: 'active' })));
    expect(await screen.findByText('Ramona Cruz')).toBeInTheDocument();
    await user.click(screen.getByText('Ramona Cruz'));
    await waitFor(() => expect(getLoan).toHaveBeenCalledWith('l-2'));
    await waitFor(() => expect(preview).toHaveBeenCalledWith(expect.objectContaining({ loan: 'l-2' })));
  });

  it('los atajos ponen el monto en «Monto recibido»', async () => {
    const { user } = await conPrestamo();
    await user.click(screen.getByRole('button', { name: /Ponerse al día/ }));
    expect(montoInput().value).toBe('11,200.00');
    await user.click(screen.getByRole('button', { name: /Cuota más vieja/ }));
    expect(montoInput().value).toBe('5,600.00');
    await user.click(screen.getByRole('button', { name: /Saldar préstamo/ }));
    expect(montoInput().value).toBe('42,550.00');
    await waitFor(() => expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({ loan: 'l-1', amount: '42550.00' })));
  });

  it('con mínimo de cuotas al saldar, el atajo «Saldar» dice cuántas cuotas lleva su interés', async () => {
    preview.mockImplementation(async (body: { amount?: string | null }) => respuesta(body, POLITICA, 3));
    await conPrestamo();
    const nota = await screen.findByText('Incluye el interés de 3 cuotas por saldo anticipado.');
    expect(nota).toHaveClass('cf-hint');
    expect(screen.getByRole('button', { name: /Saldar préstamo/ })).toHaveAccessibleDescription(
      'Incluye el interés de 3 cuotas por saldo anticipado.',
    );
  });

  it('con una sola cuota protegida, la nota va en singular', async () => {
    preview.mockImplementation(async (body: { amount?: string | null }) => respuesta(body, POLITICA, 1));
    await conPrestamo();
    expect(await screen.findByText('Incluye el interés de 1 cuota por saldo anticipado.')).toBeInTheDocument();
  });

  it('sin mínimo de cuotas al saldar no hay nota', async () => {
    await conPrestamo();
    await screen.findByRole('button', { name: /Saldar préstamo/ });
    expect(screen.queryByText(/por saldo anticipado/)).not.toBeInTheDocument();
  });

  it('«Cómo se aplica» lista las líneas de la vista previa y la cabecera dice el orden de la política', async () => {
    const { user } = await conPrestamo();
    expect(screen.getByText(/primero la mora de cada cuota, luego interés y capital/)).toBeInTheDocument();
    await user.type(montoInput(), '8000');
    const rail = screen.getByRole('region', { name: 'Cómo se aplica' });
    await within(rail).findByText('Abono a capital');
    const items = within(rail).getAllByRole('listitem').map((li) => li.textContent);
    expect(items[0]).toContain('Cuota 3');
    expect(items[0]).toContain('completa · incluye mora 500.00');
    expect(items[1]).toContain('parcial · faltan 3,750.00 · incluye mora 500.00');
    expect(items[2]).toContain('Abono a capital');
    expect(items[2]).toContain('reduce las últimas cuotas');
    expect(screen.getByRole('button', { name: 'Registrar RD$ 8,000.00' })).toBeEnabled();
  });

  it('con interés primero, la cabecera lo dice', async () => {
    preview.mockImplementation(async (body: { amount?: string | null }) =>
      respuesta(body, { orden: ['interest', 'late_fee', 'principal'], modo: 'por_cuota', sobrante: 'abono_ultimas' }),
    );
    await conPrestamo();
    expect(await screen.findByText(/primero el interés de cada cuota, luego mora y capital/)).toBeInTheDocument();
  });

  it('un monto mayor que «saldar» desactiva el botón y muestra el texto de la vista previa', async () => {
    const { user } = await conPrestamo();
    await user.type(montoInput(), '50000');
    const boton = await screen.findByRole('button', { name: 'Registrar RD$ 50,000.00' });
    expect((await screen.findAllByText('El monto supera lo que se debe para saldar: RD$ 42,550.00.')).length).toBeGreaterThan(0);
    expect(boton).toBeDisabled();
    expect(montoInput()).toHaveAttribute('aria-invalid', 'true');
    await user.click(boton);
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('Transferencia exige referencia', async () => {
    const { user } = await conPrestamo();
    await user.type(montoInput(), '5600');
    await user.click(screen.getByRole('radio', { name: /Transferencia/ }));
    const boton = await screen.findByRole('button', { name: 'Registrar RD$ 5,600.00' });
    await waitFor(() => expect(boton).toBeEnabled());
    await user.click(boton);
    expect(await screen.findByText('Escribe la referencia de la transferencia.')).toBeInTheDocument();
    expect(createPayment).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(/Referencia/), 'TRX-12345');
    await user.click(boton);
    await waitFor(() =>
      expect(createPayment).toHaveBeenCalledWith(expect.objectContaining({ payment_method: 'bank_transfer', reference_number: 'TRX-12345' })),
    );
  });

  it('al registrar envía el pago, avisa del WhatsApp y abre el detalle con el router', async () => {
    createPayment.mockResolvedValue({ id: 'p-9', payment_number: 'RC-04418', whatsapp: { sent: false, error: 'WhatsApp no está configurado o el envío falló' } });
    const { user, router } = await conPrestamo();
    expect(screen.getByLabelText('Enviar recibo por WhatsApp a 809-555-0089')).toBeChecked();
    await user.type(montoInput(), '8,000');
    await user.type(screen.getByLabelText('Notas'), 'Pagó en oficina');
    const boton = screen.getByRole('button', { name: 'Registrar RD$ 8,000.00' });
    await waitFor(() => expect(boton).toBeEnabled());
    await user.click(boton);
    await screen.findByText('detalle del pago');
    expect(router.state.location.pathname).toBe('/payments/p-9');
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        loan: 'l-1',
        amount: '8000.00',
        payment_method: 'cash',
        notes: 'Pagó en oficina',
        send_whatsapp: true,
      }),
    );
    expect(toast.success).toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('no se envió el recibo por WhatsApp'), expect.anything());
  });

  it('el error 400 de amount aparece bajo el campo', async () => {
    createPayment.mockRejectedValue({ response: { status: 400, data: { amount: ['El monto supera lo que se debe para saldar: RD$ 42,550.00.'] } } });
    const { user } = await conPrestamo();
    await user.type(montoInput(), '9000');
    const boton = screen.getByRole('button', { name: 'Registrar RD$ 9,000.00' });
    await waitFor(() => expect(boton).toBeEnabled());
    await user.click(boton);
    const error = await screen.findByText('El monto supera lo que se debe para saldar: RD$ 42,550.00.');
    expect(montoInput()).toHaveAttribute('aria-invalid', 'true');
    expect(montoInput().getAttribute('aria-describedby')).toContain(error.id);
  });

  it('el error 400 de payment_date aparece bajo el campo', async () => {
    createPayment.mockRejectedValue({ response: { status: 400, data: { payment_date: ['La fecha del pago no puede ser futura.'] } } });
    const { user } = await conPrestamo();
    await user.type(montoInput(), '9000');
    const boton = screen.getByRole('button', { name: 'Registrar RD$ 9,000.00' });
    await waitFor(() => expect(boton).toBeEnabled());
    await user.click(boton);
    const error = await screen.findByText('La fecha del pago no puede ser futura.');
    const fecha = screen.getByLabelText('Fecha del pago');
    expect(fecha).toHaveAttribute('aria-invalid', 'true');
    expect(fecha.getAttribute('aria-describedby')).toContain(error.id);
  });

  it('una fecha futura se marca en el campo y no se envía', async () => {
    const { user } = await conPrestamo();
    const fecha = screen.getByLabelText('Fecha del pago') as HTMLInputElement;
    const hoy = fecha.max;
    expect(hoy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const manana = new Date(`${hoy}T12:00:00`);
    manana.setDate(manana.getDate() + 1);
    const iso = `${manana.getFullYear()}-${String(manana.getMonth() + 1).padStart(2, '0')}-${String(manana.getDate()).padStart(2, '0')}`;
    fireEvent.change(fecha, { target: { value: iso } });
    await user.type(montoInput(), '9000');
    const boton = screen.getByRole('button', { name: 'Registrar RD$ 9,000.00' });
    await waitFor(() => expect(boton).toBeEnabled());
    await user.click(boton);
    expect(await screen.findByText('La fecha del pago no puede ser futura.')).toBeInTheDocument();
    expect(fecha).toHaveAttribute('aria-invalid', 'true');
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('si la vista previa rechaza la fecha, dice por qué', async () => {
    preview.mockRejectedValue({ response: { status: 400, data: { payment_date: ['La fecha del pago no puede ser futura.'] } } });
    montar('/payments/new?loan=l-1');
    expect((await screen.findAllByText('La fecha del pago no puede ser futura.')).length).toBeGreaterThan(0);
  });

  it('la línea de caja sólo aparece con una sesión abierta', async () => {
    getActiveSessions.mockResolvedValue([{ id: 'cs-1', cashier: '7', register_name: 'Caja #2', status: 'open' }]);
    await conPrestamo();
    expect(await screen.findByText('Caja abierta · Caja #2')).toBeInTheDocument();
  });

  it('sin sesión abierta no hay línea de caja', async () => {
    await conPrestamo();
    expect(screen.queryByText(/Caja abierta/)).not.toBeInTheDocument();
  });
});

describe('Registrar pago: «Se facturará»', () => {
  const fiscal = () => ({ id: 7, is_tenant_owner: true });

  it('con la emisión activa dice cuánto se factura (interés + mora) y el tipo E32 para una cédula', async () => {
    sesion.user = fiscal();
    getLoan.mockImplementation(async (id: string) => ({ ...LOAN, id, customer_id_type: 'cedula' }));
    const { user } = await conPrestamo();
    await user.type(montoInput(), '8000');
    // mora 500 + 500, interés 1,350 + 1,350
    expect(await screen.findByText('Se facturará: RD$ 3,700.00 · E32')).toBeInTheDocument();
    expect(getProviderConfig).toHaveBeenCalled();
  });

  it('el cliente con RNC lleva E31', async () => {
    sesion.user = fiscal();
    getLoan.mockImplementation(async (id: string) => ({ ...LOAN, id, customer_id_type: 'rnc' }));
    const { user } = await conPrestamo();
    await user.type(montoInput(), '8000');
    expect(await screen.findByText('Se facturará: RD$ 3,700.00 · E31')).toBeInTheDocument();
  });

  it('un cobro de puro capital no genera comprobante', async () => {
    sesion.user = fiscal();
    preview.mockImplementation(async (body: { amount?: string | null }) => {
      const r = respuesta(body);
      return {
        ...r,
        reparto: r.reparto && {
          ...r.reparto,
          lineas: r.reparto.lineas.map((l) => ({ ...l, mora: '0.00', interes: '0.00' })),
        },
      };
    });
    const { user } = await conPrestamo();
    await user.type(montoInput(), '8000');
    expect(await screen.findByText('Este cobro no genera comprobante (solo capital)')).toBeInTheDocument();
    expect(screen.queryByText(/Se facturará/)).not.toBeInTheDocument();
  });

  it('con la emisión apagada no dice nada', async () => {
    sesion.user = fiscal();
    getProviderConfig.mockResolvedValue({ ecf_auto_emision: false });
    const { user } = await conPrestamo();
    await user.type(montoInput(), '8000');
    await screen.findByText(/Cuota 3/);
    await waitFor(() => expect(getProviderConfig).toHaveBeenCalled());
    expect(screen.queryByText(/Se facturará/)).not.toBeInTheDocument();
    expect(screen.queryByText(/no genera comprobante/)).not.toBeInTheDocument();
  });

  it('un préstamo en otra moneda no muestra la línea (no genera comprobante automático)', async () => {
    sesion.user = fiscal();
    getLoan.mockImplementation(async (id: string) => ({ ...LOAN, id, currency: 'USD' }));
    const { user } = await conPrestamo();
    await user.type(montoInput(), '8000');
    await screen.findByText(/Cuota 3/);
    expect(screen.queryByText(/Se facturará/)).not.toBeInTheDocument();
  });

  it('sin permiso de facturación no pide la configuración ni muestra la línea', async () => {
    const { user } = await conPrestamo();
    await user.type(montoInput(), '8000');
    await screen.findByText(/Cuota 3/);
    expect(getProviderConfig).not.toHaveBeenCalled();
    expect(screen.queryByText(/Se facturará/)).not.toBeInTheDocument();
  });

  it('sin el tipo del cliente muestra solo el monto', async () => {
    sesion.user = fiscal();
    const { user } = await conPrestamo();
    await user.type(montoInput(), '8000');
    expect(await screen.findByText('Se facturará: RD$ 3,700.00')).toBeInTheDocument();
  });
});
