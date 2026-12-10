import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagerDashboard } from '@/types';

const getManager = vi.fn();
vi.mock('@/lib/api/loans', () => ({ dashboardAPI: { getManager: (...a: unknown[]) => getManager(...a) } }));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 7, first_name: 'Ramón', role: 'admin' }, tenant: { id: 3 } }),
}));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));

import DashboardPage from '@/app/dashboard/page';

const COMPLETA = {
  periodo: { clave: 'month', inicio: '2026-12-01', fin: '2026-12-31' },
  generado: '2026-12-05T16:40:00-04:00',
  moneda: 'DOP',
  monedas: ['DOP'],
  cartera: { bruta: { DOP: '12450000.00' }, prestamos: 412, clientes: 347 },
  par: { '30': { pct: '2.3', saldo: '284600.00', prestamos: 18, clientes: 16 } },
  clientes: { activos: 347, nuevos_mes: 12 },
  eficiencia: { exigible: '1962150.00', cobrado: '1840500.00', pct: '93.8' },
  cuotas_hoy: {
    total: '30297.27', cobrado: '11916.67', cuotas: 5, cobradas: 2,
    filas: [
      { loan_id: 'l-1', numero: 'LN-2025-0201', cliente: 'Elena Vargas', monto: '5416.67', cobrada_a: '09:12:00' },
      { loan_id: 'l-2', numero: 'LN-2025-0187', cliente: 'Ramona Cruz', monto: '6200.00', cobrada_a: null },
    ],
  },
  solicitudes: { cantidad: 3, monto: { DOP: '380000.00' }, mas_antigua_dias: 2, filas: [] },
  mora_sin_gestion: { cantidad: 5, de_clientes: 4, peor: null },
  promesas: { hoy: 3, rotas_ayer: 2 },
} as unknown as ManagerDashboard;

let movil = true;
beforeEach(() => {
  movil = true;
  getManager.mockReset();
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('max-width: 767px') ? movil : false, media: q, addEventListener: () => {}, removeEventListener: () => {},
  }));
});
afterEach(() => vi.unstubAllGlobals());

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/dashboard', element: <DashboardPage /> }], { initialEntries: ['/dashboard'] });
  return render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
}

describe('Inicio móvil', () => {
  it('KPIs abreviados', async () => {
    getManager.mockResolvedValue(COMPLETA);
    montar();
    expect(await screen.findByText('12.45M')).toBeInTheDocument();
    expect(screen.getByText('412 préstamos')).toBeInTheDocument();
    expect(screen.getByText('284.6K')).toBeInTheDocument();
    expect(screen.getByText('+12 este mes')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/^Buen(os|as) (días|tardes|noches), Ramón$/);
    expect(screen.getByText('SÁBADO 5 · DIC · 2026')).toBeInTheDocument();
  });

  it('con dos monedas la cartera totaliza ambas, hay selector y elegir US$ pide esa moneda', async () => {
    getManager.mockResolvedValue({
      ...COMPLETA,
      monedas: ['DOP', 'USD'],
      cartera: { bruta: { DOP: '12450000.00', USD: '30000.00' }, prestamos: 412, clientes: 347 },
    });
    montar();
    const etiqueta = await screen.findByText('Cartera activa');
    expect(etiqueta.parentElement!.textContent).toContain('RD$12.45M · US$30K');
    getManager.mockResolvedValue({ ...COMPLETA, moneda: 'USD', monedas: ['DOP', 'USD'] });
    fireEvent.click(within(screen.getByRole('tablist', { name: 'Moneda' })).getByRole('tab', { name: 'US$' }));
    await waitFor(() => expect(getManager).toHaveBeenLastCalledWith('month', 'USD'));
    expect((await screen.findByText('Cobrado · dic')).parentElement!.textContent).toContain('US$1.84M');
  });

  it('con una sola moneda no hay selector ni «·» en los KPIs', async () => {
    getManager.mockResolvedValue(COMPLETA);
    montar();
    const etiqueta = await screen.findByText('Cartera activa');
    expect(etiqueta.parentElement!.textContent).not.toContain('·');
    expect(getManager).toHaveBeenCalledWith('month', undefined);
    expect(screen.queryByRole('tablist', { name: 'Moneda' })).not.toBeInTheDocument();
  });

  it('por cobrar hoy tacha lo cobrado y muestra el avance', async () => {
    getManager.mockResolvedValue(COMPLETA);
    montar();
    expect(await screen.findByText('39%')).toBeInTheDocument();
    expect(screen.getByText('Elena Vargas')).toHaveStyle({ textDecoration: 'line-through' });
    expect(screen.getByText('Ramona Cruz')).not.toHaveStyle({ textDecoration: 'line-through' });
    expect(screen.getByText('09:12')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Ramona Cruz/ })).toHaveAttribute('href', '/loans/l-2');
  });

  it('«N cuotas por cobrar hoy» usa el conteo total de la API (todas las monedas), no las filas de la moneda elegida', async () => {
    // 5 cuotas vencen hoy (entre RD$ y US$), 2 cobradas; las filas son sólo las 2 de la moneda elegida.
    getManager.mockResolvedValue(COMPLETA);
    montar();
    const lead = await screen.findByText(/cuotas por cobrar hoy/);
    expect(lead.closest('span')!.textContent).toBe('3 cuotas por cobrar hoy');
  });

  it('usa el tema del DS (cf-root) para que el modo oscuro aplique', async () => {
    getManager.mockResolvedValue(COMPLETA);
    montar();
    await screen.findByText('12.45M');
    expect(screen.getByRole('main').closest('.cf-root')).not.toBeNull();
  });

  it('no reserva la columna de hora si ninguna fila está cobrada', async () => {
    const filas = COMPLETA.cuotas_hoy!.filas.map((f) => ({ ...f, cobrada_a: null }));
    getManager.mockResolvedValue({ ...COMPLETA, cuotas_hoy: { ...COMPLETA.cuotas_hoy, filas } });
    montar();
    await screen.findByText('Ramona Cruz');
    expect(document.querySelector('.m-hora')).toBeNull();
  });

  it('requiere atención omite lo que está en cero', async () => {
    getManager.mockResolvedValue({ ...COMPLETA, promesas: { hoy: 0, rotas_ayer: 0 } });
    montar();
    const sec = (await screen.findByRole('heading', { name: 'Requiere atención' })).closest('section')!;
    expect(within(sec).getByText('Solicitudes por aprobar')).toBeInTheDocument();
    expect(within(sec).getByRole('link', { name: /Solicitudes por aprobar/ })).toHaveAttribute('href', '/loans?status=pending');
    expect(within(sec).queryByText('Promesas de pago hoy')).not.toBeInTheDocument();
  });

  it('sin permisos de cartera no pinta sus KPIs ni NaN', async () => {
    const { periodo, generado, mora_sin_gestion, promesas } = COMPLETA;
    getManager.mockResolvedValue({ periodo, generado, mora_sin_gestion, promesas });
    montar();
    await screen.findByRole('heading', { name: 'Requiere atención' });
    expect(screen.queryByText('Cartera activa')).not.toBeInTheDocument();
    expect(screen.queryByText('Por cobrar hoy')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('NaN');
  });

  it('un fallo de la API muestra el error con reintento', async () => {
    getManager.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(COMPLETA);
    montar();
    expect(await screen.findByText('No se pudo cargar el inicio')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /reintentar|intentar/i }));
    expect(await screen.findByText('12.45M')).toBeInTheDocument();
    expect(getManager).toHaveBeenCalledTimes(2);
  });

  it('en escritorio sigue pintando Gerencia', async () => {
    movil = false;
    getManager.mockResolvedValue(COMPLETA);
    montar();
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
  });
});
