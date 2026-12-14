import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getLoan = vi.fn();
const preview = vi.fn();
const waiveLateFee = vi.fn();
const getReverseAuthorizers = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: {
    getLoans: vi.fn(async () => ({ count: 0, next: null, previous: null, results: [] })),
    getLoan: (...a: unknown[]) => getLoan(...a),
    waiveLateFee: (...a: unknown[]) => waiveLateFee(...a),
  },
  schedulesAPI: { getSchedule: vi.fn() },
  paymentsAPI: {
    preview: (...a: unknown[]) => preview(...a),
    createPayment: vi.fn(),
    getReverseAuthorizers: () => getReverseAuthorizers(),
  },
}));

vi.mock('@/lib/api/cashbox', () => ({ cashboxAPI: { getActiveSessions: vi.fn(async () => []) } }));

vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 7 }, tenant: { id: 3 } }),
}));

const permisos = vi.hoisted(() => ({ negar: new Set<string>() }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !permisos.negar.has(code) }));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

import NewPaymentPage from '@/app/payments/new/page';

const LOAN = {
  id: 'l-1',
  loan_number: 'LN-2025-0089',
  customer_name: 'Carlos Díaz',
  customer_details: { id: 'c-1', full_name: 'Carlos Díaz', phone: '', id_number: '001-9876543-2' },
  interest_rate: '3.00',
  payment_amount: '5100.00',
  outstanding_balance: '37500.00',
  status: 'active',
  in_arrears: true,
  days_overdue: 54,
};

const cuota = (numero: number, mora: string, vencida: boolean) => ({
  schedule_id: `s-${numero}`,
  numero,
  vence: `2026-0${numero - 1}-15`,
  mora,
  interes: '1350.00',
  capital: '3750.00',
  debe: (Number(mora) + 5100).toFixed(2),
  vencida,
  dias_atraso: vencida ? 30 : 0,
});

const respuesta = (moraCuota3: string) => ({
  cuotas: [cuota(3, moraCuota3, true), cuota(4, '0.00', false)],
  atajos: { al_dia: '5600.00', cuota_mas_vieja: '5600.00', saldar: '10700.00' },
  reparto: null,
  error: null,
  despues: { balance_capital: '7500.00', vencido_pendiente: '5600.00', pagadas: 2, parcial: 0, al_dia: false },
  mora_regla: { tipo: 'fixed', monto: '500.00', porcentaje: null, frecuencia: 'one_time', dias_gracia: 0 },
  politica: { orden: ['late_fee', 'interest', 'principal'], modo: 'por_cuota', sobrante: 'abono_ultimas' },
});

function montar() {
  const router = createMemoryRouter([{ path: '/payments/new', element: <NewPaymentPage /> }], { initialEntries: ['/payments/new?loan=l-1'] });
  render(<RouterProvider router={router} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  permisos.negar.clear();
  getLoan.mockResolvedValue(LOAN);
  preview.mockResolvedValue(respuesta('500.00'));
  getReverseAuthorizers.mockResolvedValue([{ id: 7, full_name: 'Ana Dueña', role_label: 'Dueño' }]);
});

describe('condonar mora desde Registrar pago', () => {
  it('con mora pendiente y permiso ofrece «Condonar mora» en «Qué está pagando»', async () => {
    montar();
    await screen.findByRole('table');
    expect(screen.getByRole('button', { name: 'Condonar mora' })).toBeInTheDocument();
  });

  it('sin permiso no se ofrece', async () => {
    permisos.negar.add('late_fees.waive');
    montar();
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: 'Condonar mora' })).not.toBeInTheDocument();
  });

  it('sin mora pendiente no se ofrece', async () => {
    preview.mockResolvedValue(respuesta('0.00'));
    montar();
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: 'Condonar mora' })).not.toBeInTheDocument();
  });

  it('mientras la vista previa se recalcula, «Condonar mora» queda deshabilitado', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('table');
    expect(screen.getByRole('button', { name: 'Condonar mora' })).toBeEnabled();
    let resolver: (v: unknown) => void = () => {};
    preview.mockReturnValue(new Promise((r) => { resolver = r; }));
    await usuario.type(screen.getByLabelText('Monto recibido'), '1000');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Condonar mora' })).toBeDisabled());
    resolver(respuesta('500.00'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Condonar mora' })).toBeEnabled());
  });

  it('tras condonar vuelve a pedir el préstamo y una vista previa nueva', async () => {
    waiveLateFee.mockResolvedValue({ waivers: [], loan: { outstanding_balance: '7500.00', mora_pendiente: '0.00' } });
    const usuario = userEvent.setup();
    montar();
    await usuario.click(await screen.findByRole('button', { name: 'Condonar mora' }));
    const dialogo = await screen.findByRole('alertdialog', { name: /condonar mora de LN-2025-0089/i });
    expect(within(dialogo).getByLabelText(/monto a condonar de la cuota 3/i)).toHaveValue('500.00');
    await screen.findByRole('option', { name: /ana dueña · dueño/i });
    await usuario.type(screen.getByLabelText(/^motivo/i), 'Acuerdo con el cliente');
    await usuario.selectOptions(screen.getByLabelText(/^autoriza$/i), '7');
    await usuario.click(screen.getByLabelText('Dígito 1'));
    await usuario.paste('123456');

    preview.mockResolvedValue(respuesta('0.00'));
    const previas = preview.mock.calls.length;
    const prestamos = getLoan.mock.calls.length;
    await usuario.click(screen.getByRole('button', { name: /autorizar y condonar/i }));

    await waitFor(() =>
      expect(waiveLateFee).toHaveBeenCalledWith('l-1', expect.objectContaining({ items: [{ schedule: 's-3', amount: '500.00' }] })),
    );
    await waitFor(() => expect(preview.mock.calls.length).toBeGreaterThan(previas));
    await waitFor(() => expect(getLoan.mock.calls.length).toBeGreaterThan(prestamos));
    // Con la mora condonada la vista previa ya no la trae y el enlace desaparece.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Condonar mora' })).not.toBeInTheDocument());
  });
});
