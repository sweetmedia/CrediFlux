import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 7 }, tenant: { id: 3 } }),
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
const movil = (m: boolean) =>
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: m && q.includes('max-width: 767px'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));

async function conPrestamo() {
  const user = userEvent.setup();
  montar('/payments/new?loan=l-1');
  await screen.findByText('Carlos Díaz');
  await waitFor(() => expect(preview).toHaveBeenCalled());
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
  getLoan.mockImplementation(async (id: string) => ({ ...LOAN, id }));
  getLoans.mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
  getActiveSessions.mockResolvedValue([]);
  preview.mockImplementation(async (body: { amount?: string | null }) => respuesta(body));
  createPayment.mockResolvedValue({ id: 'p-9', payment_number: 'RC-04418' });
});
afterEach(() => vi.unstubAllGlobals());

describe('Registrar pago en teléfono', () => {
  it('móvil: atajo como chip llena el monto', async () => {
    movil(true);
    const user = await conPrestamo();
    await user.click(await screen.findByRole('tab', { name: 'Al día · 11,200.00' }));
    expect(montoInput().value).toBe('11,200.00');
    expect(screen.getByRole('tab', { name: 'Cuota vieja · 5,600.00' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Saldar · 42,550.00' })).toBeInTheDocument();
  });

  it('móvil: subtítulo con cliente, cuotas vencidas y mora; sin Cancelar', async () => {
    movil(true);
    await conPrestamo();
    expect(await screen.findByText(/Carlos Díaz · 2 cuotas vencidas · mora RD\$ 1,000\.00/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Cancelar' })).not.toBeInTheDocument();
  });

  it('móvil: el botón fijo dice el monto y es el que registra', async () => {
    movil(true);
    const user = await conPrestamo();
    expect(screen.getByRole('button', { name: 'Registrar pago' })).toBeDisabled();
    await user.click(await screen.findByRole('tab', { name: 'Al día · 11,200.00' }));
    const boton = await screen.findByRole('button', { name: 'Registrar RD$ 11,200.00' });
    expect(document.querySelector('.m-sticky')).toContainElement(boton);
    await waitFor(() => expect(boton).toBeEnabled());
    await user.click(boton);
    await waitFor(() => expect(createPayment).toHaveBeenCalledWith(expect.objectContaining({ loan: 'l-1', amount: '11200.00', payment_method: 'cash' })));
  });

  it('móvil: método como segmentado; Transf. pide referencia como en escritorio', async () => {
    movil(true);
    const user = await conPrestamo();
    expect(screen.getByRole('radio', { name: 'Efectivo' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: 'Transf.' }));
    expect(screen.getByRole('radio', { name: 'Transf.' })).toHaveAttribute('aria-checked', 'true');
    await user.click(await screen.findByRole('tab', { name: 'Al día · 11,200.00' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Registrar RD$ 11,200.00' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Registrar RD$ 11,200.00' }));
    expect(await screen.findByText('Escribe la referencia de la transferencia.')).toBeInTheDocument();
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('móvil: con mínimo al saldar muestra la nota y conserva «Cómo se aplica»', async () => {
    movil(true);
    preview.mockImplementation(async (body: { amount?: string | null }) => respuesta(body, POLITICA, 3));
    await conPrestamo();
    expect(await screen.findByText('Incluye el interés de 3 cuotas por saldo anticipado.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Cómo se aplica' })).toBeInTheDocument();
  });

  it('móvil: «‹» vuelve al préstamo con ?loan= y a Pagos sin él', async () => {
    movil(true);
    await conPrestamo();
    expect(screen.getByRole('link', { name: '‹ LN-2025-0089' })).toHaveAttribute('href', '/loans/l-1');
    expect(screen.getByRole('button', { name: 'Cambiar' })).toBeInTheDocument();
  });

  it('móvil: sin préstamo, «‹ Pagos» lleva a /payments', async () => {
    movil(true);
    montar('/payments/new');
    expect(await screen.findByRole('link', { name: '‹ Pagos' })).toHaveAttribute('href', '/payments');
  });

  it('móvil: «Cambiar» borra el préstamo elegido y no navega', async () => {
    movil(true);
    const user = await conPrestamo();
    await user.click(screen.getByRole('button', { name: 'Cambiar' }));
    expect(await screen.findByLabelText('Buscar por número, cliente o cédula')).toBeInTheDocument();
  });

  it('escritorio sin cambios', async () => {
    movil(false);
    await conPrestamo();
    expect(screen.getByRole('link', { name: 'Cancelar' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Al día/ })).not.toBeInTheDocument();
    expect(document.querySelector('.m-sticky')).toBeNull();
  });
});
