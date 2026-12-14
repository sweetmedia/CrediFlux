import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getLoan = vi.fn();
const getLoanPayments = vi.fn();
const getLateFeeWaivers = vi.fn();
const waiveLateFee = vi.fn();
const voidLateFeeWaiver = vi.fn();
const getReverseAuthorizers = vi.fn();
const downloadBalanceReport = vi.fn();
const downloadAmortization = vi.fn();
const downloadIntimacion = vi.fn();
const downloadDisbursementTicket = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: {
    getLoan: (...a: unknown[]) => getLoan(...a),
    getLoanPayments: (...a: unknown[]) => getLoanPayments(...a),
    getLateFeeWaivers: (...a: unknown[]) => getLateFeeWaivers(...a),
    waiveLateFee: (...a: unknown[]) => waiveLateFee(...a),
    voidLateFeeWaiver: (...a: unknown[]) => voidLateFeeWaiver(...a),
    downloadBalanceReport: (...a: unknown[]) => downloadBalanceReport(...a),
    downloadAmortization: (...a: unknown[]) => downloadAmortization(...a),
    downloadIntimacion: (...a: unknown[]) => downloadIntimacion(...a),
    downloadDisbursementTicket: (...a: unknown[]) => downloadDisbursementTicket(...a),
  },
  guarantorsAPI: { list: async () => [] },
  paymentsAPI: { getReverseAuthorizers: () => getReverseAuthorizers() },
}));

const getLogs = vi.fn();
vi.mock('@/lib/api/audit', () => ({ auditAPI: { getLogs: (...a: unknown[]) => getLogs(...a) } }));

vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 7 }, tenant: { id: 3 } }),
}));

const permisos = vi.hoisted(() => ({ negar: new Set<string>() }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !permisos.negar.has(code) }));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

import LoanDetailPage from '@/app/loans/[id]/page';

const cuota = (n: number, over: Record<string, unknown> = {}) => ({
  id: `s-${n}`,
  loan: 'l-1',
  loan_number: 'LN-2025-0089',
  customer_name: 'Carlos Díaz',
  installment_number: n,
  due_date: `2026-${String(n).padStart(2, '0')}-15`,
  total_amount: '5000.00',
  principal_amount: '3125.00',
  currency: 'DOP',
  interest_amount: '1875.00',
  paid_amount: '0.00',
  paid_date: null,
  status: 'overdue',
  balance: '5000.00',
  days_overdue: 30,
  late_fee_amount: '0.00',
  late_fee_paid: '0.00',
  late_fee_waived: '0.00',
  ...over,
});

const PRESTAMO = {
  id: 'l-1',
  loan_number: 'LN-2025-0089',
  customer: 'c-1',
  customer_name: 'Carlos Díaz',
  customer_details: { id: 'c-1', customer_id: 'C-1', full_name: 'Carlos Díaz', id_number: '00198765432', id_type: 'cedula' },
  loan_type: 'personal',
  principal_amount: '15000.00',
  currency: 'DOP',
  interest_rate: '2.50',
  interest_type: 'flat',
  term_months: 3,
  payment_frequency: 'monthly',
  payment_amount: '5000.00',
  outstanding_balance: '15000.00',
  total_paid: '0.00',
  total_amount: '15000.00',
  total_interest: '5625.00',
  late_fees: '750.00',
  in_arrears: true,
  days_overdue: 30,
  status: 'active',
  application_date: '2025-08-11',
  disbursement_date: '2025-08-15',
  first_payment_date: '2026-01-15',
  maturity_date: '2026-03-15',
  contract: null,
  collaterals: [],
  payment_schedules: [
    cuota(1, { late_fee_amount: '500.00', late_fee_paid: '100.00', late_fee_waived: '0.00' }),
    cuota(2, { late_fee_amount: '350.00', late_fee_paid: '0.00', late_fee_waived: '0.00' }),
    cuota(3, { status: 'pending', days_overdue: 0 }),
  ],
};

const WAIVER = {
  id: 'w-1',
  loan: 'l-1',
  schedule: 's-1',
  installment_number: 1,
  amount: '200.00',
  currency: 'DOP',
  reason: 'Cliente con buen historial',
  authorized_by: { id: 7, name: 'Ana Dueña' },
  created_by: { id: 8, name: 'Luis Almonte' },
  created_at: '2026-12-04 21:02:53',
  voided_at: null,
  voided_by: null,
  void_reason: '',
};

function montar() {
  const router = createMemoryRouter([{ path: '/loans/:id', element: <LoanDetailPage /> }], { initialEntries: ['/loans/l-1'] });
  render(<RouterProvider router={router} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  permisos.negar.clear();
  getLoan.mockResolvedValue(PRESTAMO);
  getLoanPayments.mockResolvedValue([]);
  getLateFeeWaivers.mockResolvedValue([]);
  getLogs.mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
  getReverseAuthorizers.mockResolvedValue([{ id: 7, full_name: 'Ana Dueña', role_label: 'Dueño' }]);
});

describe('condonar mora desde el préstamo', () => {
  it('con permiso y mora pendiente aparece «Condonar mora»; abre el modal con las cuotas y su mora neta', async () => {
    const usuario = userEvent.setup();
    montar();
    await usuario.click(await screen.findByRole('button', { name: 'Condonar mora' }));
    const dialogo = await screen.findByRole('alertdialog', { name: /condonar mora de LN-2025-0089/i });
    // Cuota 1: 500 − 100 pagada = 400 pendiente; cuota 2: 350. La 3 no tiene mora.
    expect(within(dialogo).getByLabelText(/monto a condonar de la cuota 1/i)).toHaveValue('400.00');
    expect(within(dialogo).getByLabelText(/monto a condonar de la cuota 2/i)).toHaveValue('350.00');
    expect(within(dialogo).queryByRole('checkbox', { name: /cuota 3/i })).not.toBeInTheDocument();
  });

  it('sin el permiso late_fees.waive no se ofrece', async () => {
    permisos.negar.add('late_fees.waive');
    montar();
    await screen.findByRole('heading', { name: 'LN-2025-0089' });
    expect(screen.queryByRole('button', { name: 'Condonar mora' })).not.toBeInTheDocument();
  });

  it.each(['pending', 'approved', 'paid', 'written_off', 'rejected'])(
    'con el préstamo en estado %s no se ofrece «Condonar mora»',
    async (estado) => {
      getLoan.mockResolvedValue({ ...PRESTAMO, status: estado });
      montar();
      await screen.findByRole('heading', { name: 'LN-2025-0089' });
      expect(screen.queryByRole('button', { name: 'Condonar mora' })).not.toBeInTheDocument();
    },
  );

  it('con el préstamo en mora (defaulted) sí se ofrece', async () => {
    getLoan.mockResolvedValue({ ...PRESTAMO, status: 'defaulted' });
    montar();
    expect(await screen.findByRole('button', { name: 'Condonar mora' })).toBeInTheDocument();
  });

  it('sin mora pendiente (toda pagada o condonada) no se ofrece', async () => {
    getLoan.mockResolvedValue({
      ...PRESTAMO,
      late_fees: '0.00',
      payment_schedules: [
        cuota(1, { late_fee_amount: '500.00', late_fee_paid: '300.00', late_fee_waived: '200.00' }),
        cuota(2, { status: 'pending' }),
      ],
    });
    montar();
    await screen.findByRole('heading', { name: 'LN-2025-0089' });
    expect(screen.queryByRole('button', { name: 'Condonar mora' })).not.toBeInTheDocument();
  });

  it('tras condonar refresca el préstamo, el cronograma y la lista de condonaciones', async () => {
    waiveLateFee.mockResolvedValue({ waivers: [WAIVER], loan: { outstanding_balance: '15000.00', mora_pendiente: '550.00' } });
    const usuario = userEvent.setup();
    montar();
    await usuario.click(await screen.findByRole('button', { name: 'Condonar mora' }));
    await screen.findByRole('option', { name: /ana dueña · dueño/i });
    await usuario.type(screen.getByLabelText(/^motivo/i), 'Cliente con buen historial');
    await usuario.selectOptions(screen.getByLabelText(/^autoriza$/i), '7');
    await usuario.click(screen.getByLabelText('Dígito 1'));
    await usuario.paste('123456');

    getLoan.mockResolvedValue({
      ...PRESTAMO,
      late_fees: '550.00',
      payment_schedules: [cuota(1, { late_fee_amount: '500.00', late_fee_paid: '100.00', late_fee_waived: '200.00' }), ...PRESTAMO.payment_schedules.slice(1)],
    });
    getLateFeeWaivers.mockResolvedValue([WAIVER]);
    const llamadasLoan = getLoan.mock.calls.length;
    const llamadasWaivers = getLateFeeWaivers.mock.calls.length;
    await usuario.click(screen.getByRole('button', { name: /autorizar y condonar/i }));

    await waitFor(() => expect(waiveLateFee).toHaveBeenCalled());
    await waitFor(() => expect(getLoan.mock.calls.length).toBeGreaterThan(llamadasLoan));
    await waitFor(() => expect(getLateFeeWaivers.mock.calls.length).toBeGreaterThan(llamadasWaivers));
    expect(toast.success).toHaveBeenCalled();
    // El cronograma muestra la mora condonada de la cuota 1.
    const tabla = await screen.findByRole('table');
    const fila1 = within(tabla).getAllByRole('row').find((r) => within(r).queryByText('1'))!;
    expect(await within(fila1).findByText(/mora condonada/i)).toBeInTheDocument();
    expect(within(fila1).getByText('RD$ 200.00')).toBeInTheDocument();
    // Y la lista de condonaciones.
    const lista = await screen.findByRole('region', { name: /condonaciones de mora/i });
    expect(within(lista).getByText(/cuota 1/i)).toBeInTheDocument();
    expect(within(lista).getByText(/cliente con buen historial/i)).toBeInTheDocument();
    expect(within(lista).getByText(/ana dueña/i)).toBeInTheDocument();
  });

  it('cada condonación vigente se puede anular y las anuladas lo dicen', async () => {
    getLateFeeWaivers.mockResolvedValue([
      WAIVER,
      { ...WAIVER, id: 'w-0', amount: '50.00', voided_at: '2026-12-04 22:00:00', voided_by: { id: 8, name: 'Luis Almonte' }, void_reason: 'Por error' },
    ]);
    voidLateFeeWaiver.mockResolvedValue({ waiver: { ...WAIVER, voided_at: 'x' }, loan: {} });
    const usuario = userEvent.setup();
    montar();
    const lista = await screen.findByRole('region', { name: /condonaciones de mora/i });
    expect(within(lista).getByText('Anulada')).toBeInTheDocument();
    expect(within(lista).getByText(/por error/i)).toBeInTheDocument();
    const anular = within(lista).getAllByRole('button', { name: /anular/i });
    expect(anular).toHaveLength(1);
    await usuario.click(anular[0]);
    await screen.findByRole('alertdialog', { name: /anular la condonación de la cuota 1/i });
    await screen.findByRole('option', { name: /ana dueña · dueño/i });
    await usuario.type(screen.getByLabelText(/^motivo/i), 'Condonada por error');
    await usuario.selectOptions(screen.getByLabelText(/^autoriza$/i), '7');
    await usuario.click(screen.getByLabelText('Dígito 1'));
    await usuario.paste('123456');
    const llamadas = getLoan.mock.calls.length;
    await usuario.click(screen.getByRole('button', { name: /autorizar y anular/i }));
    await waitFor(() => expect(voidLateFeeWaiver).toHaveBeenCalledWith('l-1', 'w-1', { reason: 'Condonada por error', authorizer_id: 7, code: '123456' }));
    await waitFor(() => expect(getLoan.mock.calls.length).toBeGreaterThan(llamadas));
  });

  it('sin permiso la lista se ve pero no ofrece «Anular»', async () => {
    permisos.negar.add('late_fees.waive');
    getLateFeeWaivers.mockResolvedValue([WAIVER]);
    montar();
    const lista = await screen.findByRole('region', { name: /condonaciones de mora/i });
    expect(within(lista).queryByRole('button', { name: /anular/i })).not.toBeInTheDocument();
  });

  it('la actividad muestra la condonación y su anulación', async () => {
    getLogs.mockResolvedValue({
      count: 2,
      next: null,
      previous: null,
      results: [
        {
          id: 'a-2',
          user: 8,
          user_email: 'luis@x.do',
          user_name: 'Luis Almonte',
          action: 'late_fee_waive_void',
          action_display: '',
          model_name: 'LateFeeWaiver',
          object_id: 'l-1',
          object_repr: '',
          changes: {},
          ip_address: null,
          user_agent: null,
          extra_data: { installment_number: 1, amount: '200.00', reason: 'Por error', authorized_by: { id: 7, name: 'Ana Dueña' } },
          timestamp: '2026-12-04T22:00:00Z',
        },
        {
          id: 'a-1',
          user: 8,
          user_email: 'luis@x.do',
          user_name: 'Luis Almonte',
          action: 'late_fee_waive',
          action_display: '',
          model_name: 'LateFeeWaiver',
          object_id: 'l-1',
          object_repr: '',
          changes: {},
          ip_address: null,
          user_agent: null,
          extra_data: { installment_number: 1, amount: '200.00', reason: 'Cliente con buen historial', authorized_by: { id: 7, name: 'Ana Dueña' } },
          timestamp: '2026-12-04T21:00:00Z',
        },
      ],
    });
    const usuario = userEvent.setup();
    montar();
    await usuario.click(await screen.findByRole('tab', { name: /actividad/i }));
    expect(await screen.findByText('Mora condonada')).toBeInTheDocument();
    expect(screen.getByText('Condonación anulada')).toBeInTheDocument();
    expect(screen.getAllByText(/cuota 1 · RD\$ 200\.00 · autorizó Ana Dueña/i)).toHaveLength(2);
  });
});

describe('impresos del préstamo', () => {
  beforeEach(() => {
    downloadBalanceReport.mockResolvedValue(undefined);
    downloadAmortization.mockResolvedValue(undefined);
    downloadIntimacion.mockResolvedValue(undefined);
    downloadDisbursementTicket.mockResolvedValue(undefined);
  });

  it('«Tabla de amortización» baja la tabla del préstamo', async () => {
    const usuario = userEvent.setup();
    montar();
    await usuario.click(await screen.findByRole('button', { name: 'Tabla de amortización' }));
    expect(downloadAmortization).toHaveBeenCalledWith('l-1');
  });

  it('«Balance de cuotas» baja carta por defecto y ofrece ticket', async () => {
    const usuario = userEvent.setup();
    montar();
    await usuario.click(await screen.findByRole('button', { name: 'Balance de cuotas' }));
    expect(downloadBalanceReport).toHaveBeenLastCalledWith('l-1');
    await usuario.click(screen.getByRole('button', { name: 'Formato del balance de cuotas' }));
    await usuario.click(screen.getByRole('button', { name: 'Ticket 80 mm' }));
    expect(downloadBalanceReport).toHaveBeenLastCalledWith('l-1', 'ticket');
  });

  it('«Intimación de pago» con contracts.create en un préstamo activo', async () => {
    const usuario = userEvent.setup();
    montar();
    await usuario.click(await screen.findByRole('button', { name: 'Intimación de pago' }));
    expect(downloadIntimacion).toHaveBeenCalledWith('l-1');
  });

  it('sin contracts.create no se ofrece la intimación', async () => {
    permisos.negar.add('contracts.create');
    montar();
    await screen.findByRole('heading', { name: 'LN-2025-0089' });
    expect(screen.queryByRole('button', { name: 'Intimación de pago' })).not.toBeInTheDocument();
  });

  it.each(['pending', 'approved', 'paid', 'written_off', 'rejected'])(
    'con el préstamo en estado %s no se ofrece la intimación',
    async (estado) => {
      getLoan.mockResolvedValue({ ...PRESTAMO, status: estado });
      montar();
      await screen.findByRole('heading', { name: 'LN-2025-0089' });
      expect(screen.queryByRole('button', { name: 'Intimación de pago' })).not.toBeInTheDocument();
    },
  );

  it('«Comprobante de desembolso» sólo en préstamos desembolsados', async () => {
    const usuario = userEvent.setup();
    montar();
    await usuario.click(await screen.findByRole('button', { name: 'Comprobante de desembolso' }));
    expect(downloadDisbursementTicket).toHaveBeenCalledWith('l-1');
  });

  it('un préstamo aprobado sin desembolsar no ofrece el comprobante', async () => {
    getLoan.mockResolvedValue({ ...PRESTAMO, status: 'approved' });
    montar();
    await screen.findByRole('heading', { name: 'LN-2025-0089' });
    expect(screen.queryByRole('button', { name: 'Comprobante de desembolso' })).not.toBeInTheDocument();
  });
});
