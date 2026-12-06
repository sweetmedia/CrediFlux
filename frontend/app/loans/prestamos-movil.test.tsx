import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoanListItem } from '@/lib/api/loans';
import PrestamosMovil from './PrestamosMovil';
import LoansListPage from './page';

const getLoans = vi.fn();
const getStats = vi.fn();
vi.mock('@/lib/api/loans', () => ({ loansAPI: { getLoans: (...a: unknown[]) => getLoans(...a), getStats: (...a: unknown[]) => getStats(...a) } }));

vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));

const base = {
  id: 'l-1', loan_number: 'LN-2025-0187', customer: 'c-1', customer_name: 'Ramona Cruz', loan_type: 'personal',
  principal_amount: 100000, interest_rate: '3', interest_type: 'french', term_months: 12, payment_frequency: 'monthly',
  payment_amount: 9000, outstanding_balance: 61234.5, total_paid: 0, status: 'active', is_overdue: false, days_overdue: 0,
  late_fees: 0, total_installments: 12, paid_installments: 5, in_arrears: false, created_at: '2026-01-01',
} as LoanListItem;

function montar(filas: LoanListItem[] = [base], over: Partial<React.ComponentProps<typeof PrestamosMovil>> = {}) {
  const props = {
    filas, total: filas.length, busqueda: '', setBusqueda: vi.fn(), filtro: 'todos' as const, setFiltro: vi.fn(),
    conteos: { todos: 9, pending: 2, approved: 1, active: 4, mora: 1, paid: 1, rejected: 0 }, orden: undefined, setOrden: vi.fn(),
    cargarMas: undefined, cargando: false, error: null, reintentar: vi.fn(), ...over,
  };
  const router = createMemoryRouter([{ path: '/loans', element: <PrestamosMovil {...props} /> }], { initialEntries: ['/loans'] });
  render(<RouterProvider router={router} />);
  return props;
}

describe('Préstamos móvil', () => {
  it('lleva cf-root para que el tema oscuro aplique', () => {
    montar();
    expect(screen.getByRole('main').closest('.cf-root')).not.toBeNull();
  });

  it('préstamo vencido muestra días y su número', () => {
    montar([{ ...base, in_arrears: true, days_overdue: 18 }]);
    expect(screen.getByText('18 D')).toBeInTheDocument();
    expect(screen.getByText('LN-2025-0187')).toBeInTheDocument();
    expect(screen.getByText('61,234.50')).toBeInTheDocument();
  });

  it('al día muestra cuotas pagadas y la fila enlaza al préstamo', () => {
    montar();
    expect(screen.getByText('Al día')).toBeInTheDocument();
    expect(screen.getByText(/5\/12 cuotas/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /LN-2025-0187/ })).toHaveAttribute('href', '/loans/l-1');
  });

  it('pendiente muestra su etiqueta y sin saldo', () => {
    montar([{ ...base, status: 'pending', outstanding_balance: 0 }]);
    expect(document.querySelector('.m-estado--info')?.textContent).toBe('Por aprobar');
    expect(screen.queryByText('61,234.50')).not.toBeInTheDocument();
  });

  it('chips de estado y filtro', () => {
    const p = montar();
    expect(screen.getAllByRole('tab')).toHaveLength(7);
    fireEvent.click(screen.getByRole('tab', { name: /Por aprobar/ }));
    expect(p.setFiltro).toHaveBeenCalledWith('pending');
  });

  it('ordenar por balance', () => {
    const p = montar();
    fireEvent.click(screen.getByRole('button', { name: /Balance/ }));
    expect(p.setOrden).toHaveBeenCalledWith({ id: 'balance', desc: false });
  });

  it('Ver más y botón Nuevo', () => {
    const p = montar([base], { total: 30, cargarMas: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'Ver más' }));
    expect(p.cargarMas).toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Nuevo' })).toHaveAttribute('href', '/loans/new');
  });
});

describe('Página de préstamos en móvil', () => {
  beforeEach(() => {
    getLoans.mockReset();
    getStats.mockReset();
    getStats.mockResolvedValue({
      officers: [], total_count: 2, pending_count: 1, approved_count: 0, active_count: 1, overdue_count: 0, paid_count: 0, rejected_count: 0,
      active_balance: 0, disbursed_month_amount: 0, disbursed_month_count: 0, overdue_30_amount: 0, overdue_30_count: 0, pending_amount: 0,
      pending_oldest_date: null,
    });
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width: 767px'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
  });
  afterEach(() => vi.unstubAllGlobals());

  function pagina(url: string) {
    const router = createMemoryRouter([{ path: '/loans', element: <LoansListPage /> }], { initialEntries: [url] });
    render(<RouterProvider router={router} />);
  }

  it('Ver más acumula la página siguiente sin duplicar', async () => {
    getLoans.mockResolvedValueOnce({ count: 2, results: [base] });
    pagina('/loans');
    expect(await screen.findByText('LN-2025-0187')).toBeInTheDocument();
    // Una sola fila cargada de dos: hay más.
    getLoans.mockClear();
    getLoans.mockResolvedValue({ count: 2, results: [{ ...base, id: 'l-2', loan_number: 'LN-2025-0200' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Ver más' }));
    expect(await screen.findByText('LN-2025-0200')).toBeInTheDocument();
    expect(screen.getByText('LN-2025-0187')).toBeInTheDocument();
    expect(getLoans).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }));
  });

  it('?status=pending abre la pestaña Por aprobar', async () => {
    getLoans.mockResolvedValue({ count: 0, results: [] });
    pagina('/loans?status=pending');
    await waitFor(() => expect(getLoans).toHaveBeenCalledWith(expect.objectContaining({ status: 'pending' })));
    expect(screen.getByRole('tab', { name: /Por aprobar/ })).toHaveAttribute('aria-selected', 'true');
  });
});
