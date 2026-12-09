import { render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getStatistics = vi.fn();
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
  schedulesAPI: { getOverdueSchedules: vi.fn().mockResolvedValue([]) },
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

beforeEach(() => vi.clearAllMocks());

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

describe('reporte de cartera', () => {
  it('sin saldo pendiente pinta «RD$ 0»', async () => {
    getStatistics.mockResolvedValue({
      ...CONTEOS, total_disbursed: {}, total_outstanding: {}, total_collected: {},
    });
    montar('/collections/reports/cartera', <CarteraReportPage />);
    await waitFor(() => expect(getStatistics).toHaveBeenCalled());
    expect(await screen.findByText('RD$ 0.00')).toBeInTheDocument();
  });
});
