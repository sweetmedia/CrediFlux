import { render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getStatistics = vi.fn();
const getOverdue = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: {
    getStatistics: (...a: unknown[]) => getStatistics(...a),
    getLoans: vi.fn().mockResolvedValue({ count: 0, next: null, previous: null, results: [] }),
  },
  collectionsAPI: {
    getReminders: vi.fn().mockResolvedValue({ results: [] }),
    getContacts: vi.fn().mockResolvedValue({ results: [] }),
    getPromisesDueToday: vi.fn().mockResolvedValue([]),
    getBrokenPromises: vi.fn().mockResolvedValue([]),
    getRequiringEscalation: vi.fn().mockResolvedValue([]),
  },
  schedulesAPI: { getOverdueSchedules: (...a: unknown[]) => getOverdue(...a), getSchedules: vi.fn().mockResolvedValue({ results: [] }) },
}));

vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 7 } }),
}));

import ReportesCobranzaPage from '@/app/collections/reports/page';
import CarteraReportPage from '@/app/collections/reports/cartera/page';

const CONTEOS = { total_loans: 3, active_loans: 2, overdue_loans: 1, defaulted_loans: 0 };

function montar(path: string, element: React.ReactElement) {
  const router = createMemoryRouter([{ path, element }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  getOverdue.mockResolvedValue([]);
});

const cuota = (over: Record<string, unknown>) => ({
  id: 'c', loan: 'l', loan_number: 'LN-1', customer_name: 'X', installment_number: 1, due_date: '2026-11-01', currency: 'DOP',
  total_amount: '1000.00', balance: '1000.00', days_overdue: 5, late_fee_amount: '0.00', late_fee_paid: '0.00', late_fee_waived: '0.00', ...over,
});

describe('reporte de cobranza', () => {
  it('con DOP y USD la recuperación usa sólo la moneda por defecto y ambos totales se pintan', async () => {
    getStatistics.mockResolvedValue({
      ...CONTEOS,
      total_disbursed: { DOP: '1000.00', USD: '5000.00' },
      total_outstanding: { DOP: '700.00', USD: '100.00' },
      total_collected: { DOP: '300.00', USD: '4900.00' },
    });
    montar('/collections/reports', <ReportesCobranzaPage />);
    expect(await screen.findByText('RD$ 700.00 · US$ 100.00')).toBeInTheDocument();
    expect(screen.getByText('RD$ 300.00 · US$ 4,900.00')).toBeInTheDocument();
    // 300 / (300 + 700) = 30.0 %; mezclando monedas daría 83.3 %.
    expect(screen.getByText('30.0%')).toBeInTheDocument();
    expect(screen.queryByText('83.3%')).not.toBeInTheDocument();
  });
});

describe('reporte de cobranza: sólo US$ en una financiera en RD$', () => {
  it('la recuperación se mide en US$, no da 0.0 %', async () => {
    getStatistics.mockResolvedValue({
      ...CONTEOS,
      total_disbursed: { USD: '5000.00' },
      total_outstanding: { USD: '100.00' },
      total_collected: { USD: '4900.00' },
    });
    montar('/collections/reports', <ReportesCobranzaPage />);
    // 4,900 / (4,900 + 100) = 98.0 %.
    expect(await screen.findByText('98.0%')).toBeInTheDocument();
  });
});

describe('reporte de cobranza: sumas en el navegador', () => {
  const STATS = { ...CONTEOS, total_disbursed: {}, total_outstanding: {}, total_collected: {} };

  it('exposición y mora vencida salen por moneda, sin sumar RD$ con US$', async () => {
    getStatistics.mockResolvedValue(STATS);
    getOverdue.mockResolvedValue([
      cuota({ id: '1', balance: '1000.10', late_fee_amount: '50.00' }),
      cuota({ id: '2', balance: '2000.20' }),
      cuota({ id: '3', currency: 'USD', balance: '300.00', late_fee_amount: '10.00' }),
    ]);
    montar('/collections/reports', <ReportesCobranzaPage />);
    expect(await screen.findByText('RD$ 3,000.30 · US$ 300.00')).toBeInTheDocument();
    expect(screen.getByText('RD$ 50.00 · US$ 10.00')).toBeInTheDocument();
  });

  it('con una sola moneda no hay «·»', async () => {
    getStatistics.mockResolvedValue(STATS);
    getOverdue.mockResolvedValue([cuota({ id: '1', balance: '1000.00' }), cuota({ id: '2', balance: '500.00' })]);
    montar('/collections/reports', <ReportesCobranzaPage />);
    expect(await screen.findByText('RD$ 1,500.00')).toBeInTheDocument();
    expect(screen.queryByText(/RD\$ [\d,.]+ · /)).toBeNull();
  });
});

describe('reporte de cartera: sumas en el navegador', () => {
  it('cada tramo suma por moneda y la fila se ve en su moneda', async () => {
    getStatistics.mockResolvedValue({ ...CONTEOS, total_disbursed: {}, total_outstanding: {}, total_collected: {} });
    getOverdue.mockResolvedValue([
      cuota({ id: '1', balance: '1000.00', days_overdue: 3 }),
      cuota({ id: '2', currency: 'USD', balance: '300.00', days_overdue: 4 }),
    ]);
    montar('/collections/reports/cartera', <CarteraReportPage />);
    expect((await screen.findAllByText('RD$ 1,000.00 · US$ 300.00')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('US$ 300.00').length).toBeGreaterThan(0);
  });
});

describe('reporte de cartera', () => {
  it('sin saldo pendiente pinta «RD$ 0»', async () => {
    getStatistics.mockResolvedValue({
      ...CONTEOS, total_disbursed: {}, total_outstanding: {}, total_collected: {},
    });
    montar('/collections/reports/cartera', <CarteraReportPage />);
    await waitFor(() => expect(getStatistics).toHaveBeenCalled());
    expect((await screen.findAllByText('RD$ 0.00')).length).toBeGreaterThan(0);
  });
});
