import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getLoan = vi.fn();
const getLoanPayments = vi.fn();
const getLateFeeWaivers = vi.fn();
const waiveLateFee = vi.fn();
const voidLateFeeWaiver = vi.fn();
const disburseLoan = vi.fn().mockResolvedValue({});
const getReverseAuthorizers = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: {
    getLoan: (...a: unknown[]) => getLoan(...a),
    getLoanPayments: (...a: unknown[]) => getLoanPayments(...a),
    getLateFeeWaivers: (...a: unknown[]) => getLateFeeWaivers(...a),
    waiveLateFee: (...a: unknown[]) => waiveLateFee(...a),
    voidLateFeeWaiver: (...a: unknown[]) => voidLateFeeWaiver(...a),
    downloadBalanceReport: vi.fn(),
    disburseLoan: (...a: unknown[]) => disburseLoan(...a),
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

function montar() {
  const router = createMemoryRouter([{ path: '/loans/:id', element: <LoanDetailPage /> }], { initialEntries: ['/loans/l-1'] });
  render(<RouterProvider router={router} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  permisos.negar.clear();
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width: 767px'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
  getLoan.mockResolvedValue(PRESTAMO);
  getLoanPayments.mockResolvedValue([]);
  getLateFeeWaivers.mockResolvedValue([]);
  getLogs.mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
  getReverseAuthorizers.mockResolvedValue([{ id: 7, full_name: 'Ana Dueña', role_label: 'Dueño' }]);
});
afterEach(() => vi.unstubAllGlobals());

describe('préstamo en teléfono (página)', () => {
  it('lleva cf-root para que el tema oscuro aplique', async () => {
    montar();
    expect((await screen.findByRole('main')).closest('.cf-root')).not.toBeNull();
  });

  it('usa la vista móvil y «Condonar mora» abre el mismo modal que en escritorio', async () => {
    const usuario = userEvent.setup();
    montar();
    expect(await screen.findByRole('heading', { name: 'LN-2025-0089' })).toBeInTheDocument();
    expect(document.querySelector('.m-sticky')).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: 'Condonar mora' }));
    const dialogo = await screen.findByRole('alertdialog', { name: /condonar mora de LN-2025-0089/i });
    expect(within(dialogo).getByLabelText(/monto a condonar de la cuota 1/i)).toHaveValue('400.00');
  });

  it('«Desembolsar» abre la confirmación y llama al servicio', async () => {
    const usuario = userEvent.setup();
    getLoan.mockResolvedValue({ ...PRESTAMO, status: 'approved', in_arrears: false, payment_schedules: [], contract_is_signed: true });
    montar();
    await usuario.click(await screen.findByRole('button', { name: 'Desembolsar' }));
    const dialogo = await screen.findByRole('alertdialog', { name: /desembolsar este préstamo/i });
    await usuario.click(within(dialogo).getByRole('button', { name: 'Desembolsar' }));
    await waitFor(() => expect(disburseLoan).toHaveBeenCalledWith('l-1'));
  });
});
