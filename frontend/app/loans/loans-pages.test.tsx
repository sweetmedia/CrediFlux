import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getLoans = vi.fn();
const getStats = vi.fn();
const getLoan = vi.fn();
const approveLoan = vi.fn();
const rejectLoan = vi.fn();
const disburseLoan = vi.fn();
const getLoanPayments = vi.fn();
const downloadBalanceReport = vi.fn();
const listGuarantors = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: {
    getLoans: (...a: unknown[]) => getLoans(...a),
    getStats: (...a: unknown[]) => getStats(...a),
    getLoan: (...a: unknown[]) => getLoan(...a),
    approveLoan: (...a: unknown[]) => approveLoan(...a),
    rejectLoan: (...a: unknown[]) => rejectLoan(...a),
    disburseLoan: (...a: unknown[]) => disburseLoan(...a),
    getLoanPayments: (...a: unknown[]) => getLoanPayments(...a),
    downloadBalanceReport: (...a: unknown[]) => downloadBalanceReport(...a),
    getLateFeeWaivers: async () => [],
  },
  guarantorsAPI: { list: (...a: unknown[]) => listGuarantors(...a) },
}));

const getContracts = vi.fn();
vi.mock('@/lib/api/contracts', () => ({
  contractsAPI: { getContracts: (...a: unknown[]) => getContracts(...a) },
}));
const getLogs = vi.fn();
vi.mock('@/lib/api/audit', () => ({ auditAPI: { getLogs: (...a: unknown[]) => getLogs(...a) } }));

const apiGet = vi.fn();
vi.mock('@/lib/api/client', async (orig) => ({
  ...(await orig<typeof import('@/lib/api/client')>()),
  apiClient: { get: (...a: unknown[]) => apiGet(...a), post: vi.fn() },
}));
const getInvoices = vi.fn();
vi.mock('@/lib/api/billing', () => ({ billingAPI: { createInvoice: vi.fn(), getInvoices: (...a: unknown[]) => getInvoices(...a) } }));

vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 7 }, tenant: { id: 3 } }),
}));

const permisos = vi.hoisted(() => ({ negar: new Set<string>() }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !permisos.negar.has(code) }));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

import LoansListPage from '@/app/loans/page';
import LoanDetailPage from '@/app/loans/[id]/page';
import ContractsPage from '@/app/contracts/page';
import NewInvoicePage from '@/app/billing/new/page';

const STATS = {
  total_count: 6,
  active_count: 3,
  active_balance: { DOP: '125000.00' },
  pending_count: 1,
  pending_amount: { DOP: '45000.00' },
  pending_oldest_date: '2026-12-02',
  approved_count: 1,
  paid_count: 1,
  rejected_count: 0,
  overdue_count: 1,
  overdue_30_count: 1,
  overdue_30_amount: { DOP: '37500.00' },
  disbursed_month_count: 1,
  disbursed_month_amount: { DOP: '20000.00' },
  officers: [{ id: 4, name: 'Ramón Peña', count: 2 }],
};

const fila = (over: Record<string, unknown>) => ({
  id: 'l-x',
  loan_number: 'LN-2026-0001',
  customer: 'c-1',
  customer_name: 'Ana Ramírez',
  customer_id_number: '00156789014',
  customer_id_type: 'cedula',
  loan_type: 'personal',
  principal_amount: 75000,
  currency: 'DOP',
  interest_rate: '2.50',
  interest_type: 'flat',
  term_months: 24,
  payment_frequency: 'monthly',
  payment_amount: 5000,
  outstanding_balance: 50000,
  total_paid: 40000,
  status: 'active',
  disbursement_date: '2025-08-15',
  first_payment_date: '2025-09-15',
  maturity_date: '2027-08-15',
  next_payment_date: '2026-12-15',
  is_overdue: false,
  days_overdue: 0,
  late_fees: 0,
  contract_id: 'k-1',
  contract_status: 'signed',
  contract_is_signed: true,
  total_installments: 24,
  paid_installments: 8,
  loan_officer_name: 'María Fernández',
  in_arrears: false,
  created_at: '2025-08-11T10:00:00Z',
  ...over,
});

const cuota = (n: number, over: Record<string, unknown> = {}) => ({
  id: `s-${n}`,
  loan: 'l-1',
  loan_number: 'LN-2025-0118',
  customer_name: 'Ana Ramírez',
  installment_number: n,
  currency: 'DOP',
  due_date: `2026-${String(n).padStart(2, '0')}-15`,
  total_amount: 5000,
  principal_amount: 3125,
  interest_amount: 1875,
  paid_amount: 0,
  paid_date: null,
  status: 'pending',
  balance: 5000,
  days_overdue: 0,
  late_fee_amount: 0,
  late_fee_paid: 0,
  ...over,
});

const PRESTAMO = {
  ...fila({ id: 'l-1', loan_number: 'LN-2025-0118' }),
  customer_details: { id: 'c-1', customer_id: 'C-0891', full_name: 'Ana Ramírez', id_number: '00156789014', id_type: 'cedula', phone: '+18295558901', email: '', status: 'active', created_at: '' },
  application_date: '2025-08-11',
  approval_date: '2025-08-12',
  approved_by_name: 'Ramón Peña',
  purpose: 'Remodelación de cocina',
  notes: '',
  total_amount: 15000,
  total_interest: 5625,
  total_interest_paid: 0,
  late_fees: 0,
  contract: {
    id: 'k-1',
    contract_number: 'CT-2025-0118',
    status: 'signed',
    template_name: 'Contrato de préstamo personal',
    generated_at: '2025-08-12T10:00:00Z',
    customer_signed_at: '2025-08-15T10:12:00Z',
    officer_signed_at: '2025-08-15T10:20:00Z',
    witness_name: null,
    witness_signed_at: null,
  },
  collaterals: [],
  payment_schedules: [cuota(1, { status: 'paid', paid_amount: 5000, balance: 0, paid_date: '2026-01-14' }), cuota(2), cuota(3)],
  recent_payments: [],
  updated_at: '2026-01-14T10:00:00Z',
};

function montar(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/loans', element: <LoansListPage /> },
      { path: '/loans/:id', element: <LoanDetailPage /> },
      { path: '/contracts', element: <ContractsPage /> },
      { path: '/billing/new', element: <NewInvoicePage /> },
      { path: '/loans/new', element: <p>nuevo préstamo</p> },
      { path: '/payments/new', element: <p>registrar pago</p> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  vi.clearAllMocks();
  permisos.negar.clear();
  getStats.mockResolvedValue(STATS);
  getLoans.mockResolvedValue({
    count: 3,
    next: null,
    previous: null,
    results: [
      fila({ id: 'l-1', loan_number: 'LN-2025-0118' }),
      fila({
        id: 'l-2',
        loan_number: 'LN-2025-0089',
        customer: 'c-2',
        customer_name: 'Carlos Díaz',
        in_arrears: true,
        is_overdue: true,
        days_overdue: 54,
        next_payment_date: '2026-10-11',
      }),
      fila({
        id: 'l-3',
        loan_number: 'LN-2026-0161',
        customer: 'c-3',
        customer_name: 'Altagracia Núñez',
        status: 'pending',
        disbursement_date: null,
        first_payment_date: null,
        maturity_date: null,
        next_payment_date: null,
        total_installments: 0,
        paid_installments: 0,
      }),
    ],
  });
  getLoan.mockResolvedValue(PRESTAMO);
  getLoanPayments.mockResolvedValue([]);
  listGuarantors.mockResolvedValue([]);
  getContracts.mockResolvedValue({ count: 1, next: null, previous: null, results: [] });
  getLogs.mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
  apiGet.mockResolvedValue({ results: [] });
  getInvoices.mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
});

describe('lista de préstamos', () => {
  it('«Ver mora» sólo sale con collections.view', async () => {
    montar('/loans');
    expect(await screen.findByRole('link', { name: 'Ver mora' })).toHaveAttribute('href', '/loans/overdue');
  });

  it('sin collections.view no hay «Ver mora»', async () => {
    permisos.negar.add('collections.view');
    montar('/loans');
    await screen.findByRole('tab', { name: /por aprobar/i });
    expect(screen.queryByRole('link', { name: 'Ver mora' })).not.toBeInTheDocument();
  });

  it('«Por aprobar» filtra en el servidor por estado pendiente', async () => {
    const usuario = userEvent.setup();
    montar('/loans');
    const tab = await screen.findByRole('tab', { name: /por aprobar/i });
    expect(tab).toHaveTextContent('1');
    await usuario.click(tab);
    await waitFor(() =>
      expect(getLoans).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'pending', page: 1 })),
    );
    expect(getLoans.mock.lastCall?.[0]).not.toHaveProperty('in_arrears');
  });

  it('?status=pending abre la pestaña «Por aprobar»', async () => {
    montar('/loans?status=pending');
    await waitFor(() => expect(getLoans).toHaveBeenCalledWith(expect.objectContaining({ status: 'pending' })));
    expect(await screen.findByRole('tab', { name: /por aprobar/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('«En mora» usa la regla única del servidor (in_arrears) y la fila muestra «Mora Nd»', async () => {
    const usuario = userEvent.setup();
    montar('/loans');
    await usuario.click(await screen.findByRole('tab', { name: /en mora/i }));
    await waitFor(() => expect(getLoans).toHaveBeenLastCalledWith(expect.objectContaining({ in_arrears: true })));
    expect(await screen.findByText('Mora 54d')).toBeInTheDocument();
  });

  it('una fecha nula se muestra «—», nunca 1969', async () => {
    montar('/loans');
    const fila = (await screen.findByRole('link', { name: 'LN-2026-0161' })).closest('tr')!;
    expect(within(fila).getAllByText('—').length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/1969|1970|Invalid Date|NaN/);
  });

  it('cada fila enlaza al expediente y al cliente; Balance ordena en el servidor', async () => {
    const usuario = userEvent.setup();
    montar('/loans');
    expect(await screen.findByRole('link', { name: 'LN-2025-0118' })).toHaveAttribute('href', '/loans/l-1');
    expect(screen.getByRole('link', { name: 'Carlos Díaz' })).toHaveAttribute('href', '/customers/c-2');
    await usuario.click(within(screen.getByRole('table')).getByRole('button', { name: /balance/i }));
    await waitFor(() =>
      expect(getLoans).toHaveBeenLastCalledWith(expect.objectContaining({ ordering: 'outstanding_balance', page: 1 })),
    );
  });

  it('el resumen y los KPI vienen del servidor', async () => {
    montar('/loans');
    expect(await screen.findByText(/esperando aprobación/i)).toBeInTheDocument();
    expect(screen.getByText('RD$ 125K')).toBeInTheDocument();
    expect(screen.getByText('RD$ 37.5K')).toBeInTheDocument();
  });

  it('los KPI de cartera traen un total por moneda y una sola moneda sólo su símbolo', async () => {
    getStats.mockResolvedValue({
      ...STATS,
      active_balance: { DOP: '125000.00', USD: '8000.00' },
      pending_amount: { USD: '500.00' },
    });
    montar('/loans');
    expect(await screen.findByText('RD$ 125K · US$ 8K')).toBeInTheDocument();
    expect(screen.getByText('US$ 500.00')).toBeInTheDocument();
    expect(screen.queryByText(/RD\$ 0 · US\$ 500/)).not.toBeInTheDocument();
  });

  it('filtra por tipo y por oficial en el servidor', async () => {
    const usuario = userEvent.setup();
    montar('/loans');
    await screen.findByRole('link', { name: 'LN-2025-0118' });
    await usuario.click(screen.getByRole('button', { name: 'Negocio' }));
    await waitFor(() => expect(getLoans).toHaveBeenLastCalledWith(expect.objectContaining({ loan_type: 'business' })));
    await usuario.selectOptions(screen.getByRole('combobox', { name: /oficial/i }), '4');
    await waitFor(() => expect(getLoans).toHaveBeenLastCalledWith(expect.objectContaining({ loan_officer: '4' })));
    expect(getStats).toHaveBeenLastCalledWith(expect.objectContaining({ loan_type: 'business', loan_officer: '4' }));
  });

  it('«Por desembolsar» va entre «Por aprobar» y «Activos» y filtra los aprobados', async () => {
    const usuario = userEvent.setup();
    montar('/loans');
    const tab = await screen.findByRole('tab', { name: /por desembolsar/i });
    const nombres = screen.getAllByRole('tab').map((t) => t.textContent ?? '');
    const i = nombres.findIndex((n) => /por desembolsar/i.test(n));
    expect(nombres[i - 1]).toMatch(/por aprobar/i);
    expect(nombres[i + 1]).toMatch(/activos/i);
    expect(tab).toHaveTextContent('1');
    await usuario.click(tab);
    await waitFor(() =>
      expect(getLoans).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'approved', page: 1 })),
    );
  });

  it('Estado ordena en el servidor agrupando la mora dentro de cada estado', async () => {
    const usuario = userEvent.setup();
    montar('/loans');
    await screen.findByRole('link', { name: 'LN-2025-0118' });
    await usuario.click(within(screen.getByRole('table')).getByRole('button', { name: /estado/i }));
    await waitFor(() =>
      expect(getLoans).toHaveBeenLastCalledWith(expect.objectContaining({ ordering: 'status,_in_arrears' })),
    );
  });

  it('una respuesta lenta de la pestaña anterior no pisa las filas de la nueva', async () => {
    const usuario = userEvent.setup();
    let soltarVieja: (v: unknown) => void = () => {};
    const vieja = new Promise((r) => {
      soltarVieja = r;
    });
    getLoans.mockImplementation((p: { status?: string }) =>
      p.status === 'paid'
        ? Promise.resolve({ count: 1, next: null, previous: null, results: [fila({ id: 'l-9', loan_number: 'LN-PAGADO', status: 'paid' })] })
        : vieja,
    );
    montar('/loans');
    await usuario.click(await screen.findByRole('tab', { name: /liquidados/i }));
    expect(await screen.findByRole('link', { name: 'LN-PAGADO' })).toBeInTheDocument();
    soltarVieja({ count: 1, next: null, previous: null, results: [fila({ id: 'l-8', loan_number: 'LN-VIEJO' })] });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole('link', { name: 'LN-PAGADO' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'LN-VIEJO' })).not.toBeInTheDocument();
  });
});

describe('expediente del préstamo', () => {
  it('pendiente: muestra Aprobar y Rechazar, no Registrar pago', async () => {
    getLoan.mockResolvedValue({ ...PRESTAMO, status: 'pending', contract: { ...PRESTAMO.contract, status: 'pending_signature', customer_signed_at: null, officer_signed_at: null } });
    montar('/loans/l-1');
    expect(await screen.findByRole('button', { name: /^aprobar/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^rechazar/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /registrar pago/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /desembolsar/i })).not.toBeInTheDocument();
  });

  it('rechazar pide confirmación con motivo y muestra el error del servidor en español', async () => {
    const usuario = userEvent.setup();
    getLoan.mockResolvedValue({ ...PRESTAMO, status: 'pending' });
    rejectLoan.mockRejectedValue({ response: { status: 400, data: { error: 'Solo se pueden rechazar préstamos pendientes' } } });
    montar('/loans/l-1');
    await usuario.click(await screen.findByRole('button', { name: /^rechazar/i }));
    const dialogo = await screen.findByRole('alertdialog');
    const confirmar = within(dialogo).getByRole('button', { name: /rechazar préstamo/i });
    expect(confirmar).toBeDisabled();
    await usuario.type(within(dialogo).getByLabelText(/motivo/i), 'Ingresos insuficientes');
    await usuario.click(confirmar);
    expect(rejectLoan).toHaveBeenCalledWith('l-1', 'Ingresos insuficientes');
    expect(await screen.findByText('Solo se pueden rechazar préstamos pendientes')).toBeInTheDocument();
  });

  it('activo: Registrar pago lleva el préstamo y no hay Aprobar', async () => {
    montar('/loans/l-1');
    const pagar = await screen.findByRole('link', { name: /registrar pago/i });
    expect(pagar).toHaveAttribute('href', '/payments/new?loan=l-1');
    expect(screen.queryByRole('button', { name: /^aprobar/i })).not.toBeInTheDocument();
  });

  it('«Mora y recargos» muestra la mora pendiente que calcula el servidor (late_fees)', async () => {
    getLoan.mockResolvedValue({ ...PRESTAMO, late_fees: '5958.33', in_arrears: true, days_overdue: 39 });
    montar('/loans/l-1');
    const kpi = (await screen.findByText('Mora y recargos')).closest('.cf-kpi') as HTMLElement;
    expect(within(kpi).getByText("5,958")).toBeInTheDocument();
    expect(within(kpi).getByText('39 días de atraso')).toBeInTheDocument();
  });

  it('aprobado sin firma del cliente: Desembolsar espera la firma', async () => {
    getLoan.mockResolvedValue({
      ...PRESTAMO,
      status: 'approved',
      contract_is_signed: false,
      contract: { ...PRESTAMO.contract, status: 'pending_signature', customer_signed_at: null, officer_signed_at: null },
    });
    montar('/loans/l-1');
    expect(await screen.findByRole('button', { name: /desembolsar/i })).toBeDisabled();
    expect(screen.queryByRole('link', { name: /registrar pago/i })).not.toBeInTheDocument();
  });

  it('amortización con totales y documentos con el estado de firmas', async () => {
    const usuario = userEvent.setup();
    montar('/loans/l-1');
    const tabla = await screen.findByRole('table');
    const pie = tabla.querySelector('tfoot')!;
    expect(within(pie).getByText('Totales')).toBeInTheDocument();
    expect(within(pie).getByText('RD$ 15,000.00')).toBeInTheDocument();
    await usuario.click(screen.getByRole('tab', { name: /documentos/i }));
    expect(await screen.findByText(/CT-2025-0118/)).toBeInTheDocument();
    expect(screen.getByText(/2 de 2 firmas/i)).toBeInTheDocument();
  });

  it('Actividad sin acceso a la bitácora muestra un estado propio, sin texto interno', async () => {
    const usuario = userEvent.setup();
    permisos.negar.add('settings.audit');
    montar('/loans/l-1');
    await usuario.click(await screen.findByRole('tab', { name: /actividad/i }));
    expect(await screen.findByText(/la ven quienes tienen acceso a auditoría/i)).toBeInTheDocument();
    expect(getLogs).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/endpoint|MVP|legacy|demo/i);
  });

  it('sin desembolso las fechas son «—»', async () => {
    getLoan.mockResolvedValue({ ...PRESTAMO, status: 'pending', disbursement_date: null, first_payment_date: null, maturity_date: null, payment_schedules: [] });
    montar('/loans/l-1');
    await screen.findByRole('button', { name: /^aprobar/i });
    expect(document.body.textContent).not.toMatch(/1969|1970|Invalid Date|NaN/);
  });
});

const FACTURA = (o: Record<string, unknown>) => ({
  id: 'inv-1', encf_number: 'E310000000012', ecf_type: '31', ecf_type_display: 'Factura de Crédito Fiscal',
  comprador_razon_social: 'Carlos Díaz', comprador_rnc: '', total: '3700.00', total_currency: 'DOP',
  status: 'accepted', status_display: 'Aceptado', origin: 'cobro', issue_date: '2026-04-10',
  dgii_status: '', dgii_submitted_at: null, created_at: '2026-04-10T14:41:00', payment: 'p-1', payment_number: 'RC-04418', ...o,
});

describe('préstamo: comprobantes fiscales', () => {
  const irAPagos = async () => {
    const usuario = userEvent.setup();
    montar('/loans/l-1');
    await usuario.click(await screen.findByRole('tab', { name: /pagos/i }));
    return usuario;
  };

  it('lista los comprobantes del préstamo, ordenable, con enlace al cobro', async () => {
    getInvoices.mockImplementation(async (f: { origin?: string }) => ({
      count: 1, next: null, previous: null,
      results: f.origin === 'cobro'
        ? [FACTURA({}), FACTURA({ id: 'inv-3', encf_number: 'E320000000020', ecf_type: '32', total: '900.00', issue_date: '2026-05-10', payment: 'p-2', payment_number: 'RC-04500', status: 'queued', status_display: 'Por emitir' })]
        : [FACTURA({ id: 'inv-2', encf_number: 'E340000000003', ecf_type: '34', origin: 'reverso', issue_date: '2026-04-12', status_display: 'Aceptado' })],
    }));
    await irAPagos();
    const seccion = (await screen.findByRole('heading', { name: 'Comprobantes fiscales' })).closest('section') as HTMLElement;
    expect(getInvoices).toHaveBeenCalledWith(expect.objectContaining({ loan: 'l-1', origin: 'cobro' }));
    expect(getInvoices).toHaveBeenCalledWith(expect.objectContaining({ loan: 'l-1', origin: 'reverso' }));
    const tabla = await within(seccion).findByRole('table');
    const filas = within(tabla).getAllByRole('row');
    expect(filas).toHaveLength(4);
    expect(within(tabla).getByText('E310000000012')).toBeInTheDocument();
    expect(within(tabla).getByText('Por emitir')).toBeInTheDocument();
    expect(within(within(tabla).getByText('E340000000003').closest('tr') as HTMLElement).getByText(/Nota de crédito/)).toBeInTheDocument();
    expect(within(tabla).getAllByRole('link', { name: 'RC-04418' })[0]).toHaveAttribute('href', '/payments/p-1');
    for (const h of ['Fecha', 'e-NCF', 'Tipo', 'Cobro', 'Monto', 'Estado']) {
      expect(within(tabla).getByRole('button', { name: new RegExp(h, 'i') })).toHaveClass('cf-sort');
    }
  });

  it('pide hasta 500 por origen y, si hay más, dice cuántos muestra de cuántos', async () => {
    getInvoices.mockImplementation(async (f: { origin?: string }) => ({
      count: f.origin === 'cobro' ? 620 : 1, next: null, previous: null,
      results: f.origin === 'cobro'
        ? [FACTURA({}), FACTURA({ id: 'inv-3', encf_number: 'E320000000020', payment: 'p-2', payment_number: 'RC-04500' })]
        : [FACTURA({ id: 'inv-2', encf_number: 'E340000000003', ecf_type: '34', origin: 'reverso' })],
    }));
    await irAPagos();
    const seccion = (await screen.findByRole('heading', { name: 'Comprobantes fiscales' })).closest('section') as HTMLElement;
    expect(getInvoices).toHaveBeenCalledWith(expect.objectContaining({ origin: 'cobro', page_size: 500 }));
    expect(getInvoices).toHaveBeenCalledWith(expect.objectContaining({ origin: 'reverso', page_size: 500 }));
    expect(await within(seccion).findByText('Mostrando 3 de 621')).toBeInTheDocument();
  });

  it('con todos los comprobantes cargados no muestra el aviso de cuántos', async () => {
    getInvoices.mockImplementation(async (f: { origin?: string }) => ({
      count: f.origin === 'cobro' ? 1 : 0, next: null, previous: null, results: f.origin === 'cobro' ? [FACTURA({})] : [],
    }));
    await irAPagos();
    const seccion = (await screen.findByRole('heading', { name: 'Comprobantes fiscales' })).closest('section') as HTMLElement;
    await within(seccion).findByRole('table');
    expect(within(seccion).queryByText(/^Mostrando/)).not.toBeInTheDocument();
  });

  it('sin comprobantes lo dice', async () => {
    await irAPagos();
    expect(await screen.findByText(/Sin comprobantes fiscales/)).toBeInTheDocument();
  });

  it('sin billing.view no aparece la sección ni se piden los comprobantes', async () => {
    permisos.negar.add('billing.view');
    await irAPagos();
    await screen.findByText(/Sin pagos/);
    expect(screen.queryByRole('heading', { name: 'Comprobantes fiscales' })).not.toBeInTheDocument();
    expect(getInvoices).not.toHaveBeenCalled();
  });
});

describe('préstamo en otra moneda', () => {
  it('el detalle de un préstamo en USD muestra «US$» en KPIs, cronograma y nunca «RD$»', async () => {
    getLoan.mockResolvedValue({
      ...PRESTAMO,
      currency: 'USD',
      payment_schedules: PRESTAMO.payment_schedules.map((c) => ({ ...c, currency: 'USD' })),
    });
    montar('/loans/l-1');
    await screen.findAllByText('LN-2025-0118');
    await waitFor(() => expect(document.body.textContent).toMatch(/US\$/));
    expect(document.body.textContent).not.toMatch(/RD\$/);
  });

  it('la lista de préstamos muestra el símbolo de cada fila', async () => {
    getLoans.mockResolvedValue({
      count: 2,
      next: null,
      previous: null,
      results: [
        fila({ id: 'l-1', loan_number: 'LN-USD', currency: 'USD' }),
        fila({ id: 'l-2', loan_number: 'LN-DOP', currency: 'DOP' }),
      ],
    });
    montar('/loans');
    const usd = (await screen.findByRole('link', { name: 'LN-USD' })).closest('tr')!;
    const dop = screen.getByRole('link', { name: 'LN-DOP' }).closest('tr')!;
    expect(usd.textContent).toMatch(/US\$/);
    expect(usd.textContent).not.toMatch(/RD\$/);
    expect(dop.textContent).toMatch(/RD\$/);
  });
});

describe('enlaces rotos del demo', () => {
  it('Contratos: «Ver plantillas» va a /contract-templates y «Nuevo contrato» abre la solicitud desde contrato', async () => {
    montar('/contracts');
    const plantillas = await screen.findAllByRole('link', { name: /ver plantillas/i });
    for (const l of plantillas) expect(l).toHaveAttribute('href', '/contract-templates');
    const nuevos = screen.getAllByRole('link', { name: /nuevo contrato/i });
    expect(nuevos.length).toBeGreaterThan(0);
    for (const l of nuevos) expect(l).toHaveAttribute('href', '/loans/new?from=contract');
  });

  it('Nueva factura pide los clientes a /api/loans/customers/', async () => {
    montar('/billing/new');
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    expect(apiGet.mock.calls[0][0]).toMatch(/^\/api\/loans\/customers\//);
  });
});
