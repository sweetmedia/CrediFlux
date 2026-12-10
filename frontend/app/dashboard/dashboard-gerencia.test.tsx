import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagerDashboard } from '@/types';

const getManager = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  dashboardAPI: { getManager: (...a: unknown[]) => getManager(...a) },
}));

vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 7, first_name: 'Ramón' }, tenant: { id: 3 } }),
}));

const permisos = vi.hoisted(() => ({ negar: new Set<string>() }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !permisos.negar.has(code) }));

import DashboardPage from '@/app/dashboard/page';

const MESES = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];

const COMPLETA: ManagerDashboard = {
  periodo: { clave: 'month', inicio: '2026-12-01', fin: '2026-12-31' },
  generado: '2026-12-05T16:40:00-04:00',
  moneda: 'DOP',
  monedas: ['DOP'],
  cartera: { bruta: { DOP: '12450000.00' }, prestamos: 412, clientes: 347 },
  antiguedad: [
    { tramo: 'al_dia', prestamos: 361, saldo: '10890000.00', pct: '87.5' },
    { tramo: '1_30', prestamos: 33, saldo: '1275400.00', pct: '10.2' },
    { tramo: '31_60', prestamos: 11, saldo: '184200.00', pct: '1.5' },
    { tramo: '61_90', prestamos: 4, saldo: '62800.00', pct: '0.5' },
    { tramo: '90_mas', prestamos: 3, saldo: '37600.00', pct: '0.3' },
  ],
  par: {
    '30': { pct: '2.3', saldo: '284600.00', prestamos: 18, clientes: 16 },
    '60': { pct: '0.8', saldo: '100400.00', prestamos: 7, clientes: 7 },
    '90': { pct: '0.3', saldo: '37600.00', prestamos: 3, clientes: 3 },
  },
  clientes: { activos: 347, nuevos_mes: 12 },
  por_tipo: [
    { tipo: 'personal', etiqueta: 'Personal', prestamos: 206, saldo: '4820000.00' },
    { tipo: 'business', etiqueta: 'Negocio', prestamos: 94, saldo: '4150000.00' },
  ],
  eficiencia: { exigible: '1962150.00', cobrado: '1840500.00', pct: '93.8' },
  programado_vs_cobrado: MESES.map((mes, i) => ({
    mes,
    programado: '1500000.00',
    cobrado: '1400000.00',
    pct: '93.3',
    parcial: i === 11,
  })),
  recaudado_vs_desembolsado: { recaudado: '1840500.00', desembolsado: '1760000.00', prestamos_nuevos: 23, neto: '80500.00' },
  cuotas_hoy: {
    total: '30297.27',
    cobrado: '11916.67',
    cuotas: 5,
    cobradas: 2,
    filas: [
      { loan_id: 'l-1', numero: 'LN-2025-0201', cliente: 'Elena Vargas', monto: '5416.67', cobrada_a: '09:12:00' },
      { loan_id: 'l-2', numero: 'LN-2025-0187', cliente: 'Ramona Cruz', monto: '6200.00', cobrada_a: null },
    ],
  },
  solicitudes: {
    cantidad: 3,
    monto: { DOP: '380000.00' },
    mas_antigua_dias: 2,
    filas: [
      { loan_id: 's-1', numero: 'LN-2026-0164', tipo: 'Personal', cliente: 'Altagracia Núñez', oficial: 'Ramón Peña', monto: '45000.00', moneda: 'DOP', espera: 2 },
      { loan_id: 's-2', numero: 'LN-2026-0165', tipo: 'Negocio', cliente: 'Rafael Then', oficial: null, monto: '185000.00', moneda: 'DOP', espera: 1 },
      { loan_id: 's-3', numero: 'LN-2026-0162', tipo: 'Negocio', cliente: 'Pedro Castillo', oficial: 'María Fernández', monto: '150000.00', moneda: 'DOP', espera: 0 },
    ],
  },
  mora_sin_gestion: {
    cantidad: 5,
    de_clientes: 4,
    peor: { loan_id: 'm-1', numero: 'LN-2026-0045', cliente: 'Francisco Ureña', dias_atraso: 40, vencido: '12000.00', moneda: 'DOP' },
  },
  promesas: { hoy: 3, rotas_ayer: 2 },
};

/** Elemento cuyo texto completo es `t` (aunque esté repartido en varios nodos). */
const porTexto = (t: string) => (_: string, el: Element | null) =>
  !!el && el.textContent === t && Array.from(el.children).every((c) => c.textContent !== t);

/** Celdas de la fila Total de «Composición de cartera». */
async function totalComposicion() {
  const seccion = (await screen.findByRole('heading', { level: 3, name: 'Composición de cartera' })).closest('section')!;
  const fila = seccion.querySelector('tfoot tr')!;
  return Array.from(fila.querySelectorAll('td')).map((td) => td.textContent?.trim());
}

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/dashboard', element: <DashboardPage /> },
      { path: '*', element: <p>otra página</p> },
    ],
    { initialEntries: ['/dashboard'] },
  );
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getManager.mockReset();
  permisos.negar = new Set();
});

describe('Dashboard de Gerencia', () => {
  it('pinta los cuatro bloques con una respuesta completa', async () => {
    getManager.mockResolvedValue(COMPLETA);
    montar();

    expect(await screen.findByRole('heading', { level: 2, name: 'Salud de la cartera' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getByText(/— Gerencia$/)).toBeInTheDocument();
    expect(screen.getByText(/^Buen(os|as) (días|tardes|noches), Ramón\./)).toBeInTheDocument();
    expect(getManager).toHaveBeenCalledWith('month', undefined);

    // 01
    expect(screen.getAllByText(porTexto('RD$ 12,450,000.00')).length).toBeGreaterThan(0);
    expect(screen.getByText(porTexto('412 préstamos (347 clientes)'))).toBeInTheDocument();
    expect(screen.getByText('PAR30 · cartera en riesgo')).toBeInTheDocument();
    expect(screen.getAllByText('2.3 %').length).toBeGreaterThan(0);
    expect(screen.getByText('Eficiencia de cobro · diciembre')).toBeInTheDocument();
    expect(screen.getByText('93.8 %')).toBeInTheDocument();
    expect(screen.getByText('Clientes activos')).toBeInTheDocument();
    expect(screen.getByText('+12 en diciembre')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /87\.5 % al día/ })).toBeInTheDocument();

    // 02
    expect(screen.getByRole('heading', { level: 2, name: 'Requiere atención' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '3 solicitudes por aprobar · RD$ 380,000.00' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '5 préstamos (4 clientes) en mora +30 sin gestión en 7 días' })).toBeInTheDocument();
    expect(screen.queryByText(/De 4 clientes/)).not.toBeInTheDocument();
    expect(screen.getByText(porTexto('RD$ 284,600.00 · 18 préstamos (16 clientes)'))).toBeInTheDocument();
    expect(screen.getByText(/Francisco Ureña/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '2 promesas de pago rotas ayer' })).toBeInTheDocument();
    expect(screen.getByText(/Hoy vencen 3 promesas/)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Revisar' })).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Espera' })).toBeInTheDocument();

    // 03
    expect(screen.getByRole('heading', { level: 2, name: 'Gestión de hoy' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Cobro del día' })).toBeInTheDocument();
    expect(screen.getByText('Cobrada 09:12')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Cuotas de hoy cobradas' })).toHaveAttribute('aria-valuenow', '39');

    // 04
    expect(screen.getByRole('heading', { level: 2, name: 'Análisis' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Cuotas programadas vs cobradas' })).toBeInTheDocument();
    expect(screen.getByText('Programado 12 meses')).toBeInTheDocument();
    expect(screen.getByText('Cobrado 12 meses')).toBeInTheDocument();
    expect(screen.getByText('Eficiencia 12 meses')).toBeInTheDocument();
    expect(
      screen.getByText(
        /el cobrado, todos los pagos que entraron ese mes, también los adelantos y los saldos anticipados\. Por eso un mes puede pasar del 100 % y no coincide con la «Eficiencia de cobro»\./,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Composición de cartera' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Cartera en riesgo' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Recaudado vs desembolsado' })).toBeInTheDocument();
    expect(screen.getAllByText('Ver los datos del gráfico').length).toBeGreaterThan(0);

    // Acciones
    expect(screen.getByRole('link', { name: 'Reporte de cartera' })).toHaveAttribute('href', '/collections/reports/cartera');
    expect(screen.getByRole('link', { name: 'Nuevo préstamo' })).toHaveAttribute('href', '/loans/new');

    // Nada sin fuente.
    const texto = document.body.textContent ?? '';
    for (const prohibido of ['Finanzas', 'Ruta', 'Banreservas', 'vs marzo', 'Cierre del día', 'Por decidir']) {
      expect(texto).not.toContain(prohibido);
    }
  });

  it('la fila Total de la composición suma los tramos (saldo y %), no la cartera bruta ni 100', async () => {
    getManager.mockResolvedValue({
      ...COMPLETA,
      cartera: { ...COMPLETA.cartera, bruta: { DOP: '99999999.00' } },
      antiguedad: [
        { tramo: 'al_dia', prestamos: 2, saldo: '1000.10', pct: '33.3' },
        { tramo: '1_30', prestamos: 1, saldo: '1000.20', pct: '33.3' },
        { tramo: '31_60', prestamos: 1, saldo: '1000.00', pct: '33.3' },
        { tramo: '61_90', prestamos: 0, saldo: '0.00', pct: '0.0' },
        { tramo: '90_mas', prestamos: 0, saldo: '0.00', pct: '0.0' },
      ],
    });
    montar();
    const total = await totalComposicion();
    expect(total).toEqual(['Total', '4', 'RD$ 3,000.30', '99.9']);
  });

  it('con cartera en cero la fila Total dice 0.00 y «—»', async () => {
    getManager.mockResolvedValue({
      ...COMPLETA,
      cartera: { bruta: {}, prestamos: 0, clientes: 0 },
      antiguedad: COMPLETA.antiguedad!.map((t) => ({ ...t, prestamos: 0, saldo: '0.00', pct: '0.0' })),
    });
    montar();
    expect(await totalComposicion()).toEqual(['Total', '0', 'RD$ 0.00', '—']);
  });

  it('la meta de cobro sale vacía con su enlace a Configuración', async () => {
    getManager.mockResolvedValue(COMPLETA);
    montar();
    expect(await screen.findByText('Define tu meta de cobro mensual')).toBeInTheDocument();
    expect(
      screen.getByText('Con una meta verás aquí el avance del mes y lo que falta por cobrar cada día.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Definir meta en Configuración' })).toHaveAttribute('href', '/settings/loans');
  });

  it('sin `solicitudes` no aparece esa alerta ni su tabla', async () => {
    const { solicitudes: _, ...sin } = COMPLETA;
    getManager.mockResolvedValue(sin);
    montar();
    await screen.findByRole('heading', { level: 2, name: 'Requiere atención' });
    expect(screen.queryByText(/solicitud/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Revisar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Espera' })).not.toBeInTheDocument();
  });

  it('sin bloques de atención ni de cartera no pinta esas secciones', async () => {
    getManager.mockResolvedValue({ periodo: COMPLETA.periodo, generado: COMPLETA.generado });
    permisos.negar = new Set(['loans.create']);
    montar();
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    await waitFor(() => expect(getManager).toHaveBeenCalled());
    expect(screen.queryByRole('heading', { name: 'Salud de la cartera' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Requiere atención' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Gestión de hoy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Análisis' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Nuevo préstamo' })).not.toBeInTheDocument();
  });

  it('con los bloques de atención en cero dice que no hay nada que decidir', async () => {
    getManager.mockResolvedValue({
      ...COMPLETA,
      solicitudes: { cantidad: 0, monto: {}, mas_antigua_dias: null, filas: [] },
      mora_sin_gestion: { cantidad: 0, de_clientes: 0, peor: null },
      promesas: { hoy: 0, rotas_ayer: 0 },
    });
    montar();
    expect(await screen.findByText('Nada que decidir ahora.')).toBeInTheDocument();
  });

  it('sin collections.view no enlaza a /loans/overdue', async () => {
    permisos.negar = new Set(['collections.view']);
    getManager.mockResolvedValue(COMPLETA);
    const { container } = montar();
    await screen.findByRole('heading', { level: 2, name: 'Salud de la cartera' });
    expect(container.querySelector('a[href="/loans/overdue"]')).toBeNull();
  });

  it('con collections.view sí enlaza a /loans/overdue', async () => {
    getManager.mockResolvedValue(COMPLETA);
    const { container } = montar();
    await screen.findByRole('heading', { level: 2, name: 'Salud de la cartera' });
    expect(container.querySelector('a[href="/loans/overdue"]')).not.toBeNull();
  });

  it('cambiar a «Trimestre» pide period=quarter', async () => {
    const user = userEvent.setup();
    getManager.mockResolvedValue(COMPLETA);
    montar();
    await screen.findByRole('heading', { level: 2, name: 'Salud de la cartera' });
    getManager.mockResolvedValue({ ...COMPLETA, periodo: { clave: 'quarter', inicio: '2026-10-01', fin: '2026-12-31' } });
    await user.click(within(screen.getByRole('tablist', { name: 'Periodo de los indicadores' })).getByRole('tab', { name: 'Trimestre' }));
    await waitFor(() => expect(getManager).toHaveBeenLastCalledWith('quarter', undefined));
    expect(await screen.findByText('Eficiencia de cobro · trimestre')).toBeInTheDocument();
  });

  it('un error muestra reintentar y vuelve a pedir', async () => {
    const user = userEvent.setup();
    getManager.mockRejectedValueOnce(new Error('boom'));
    montar();
    const boton = await screen.findByRole('button', { name: /Reintentar/ });
    getManager.mockResolvedValue(COMPLETA);
    await user.click(boton);
    expect(await screen.findByRole('heading', { level: 2, name: 'Salud de la cartera' })).toBeInTheDocument();
    expect(getManager).toHaveBeenCalledTimes(2);
  });
  describe('por moneda', () => {
    const DOS = {
      ...COMPLETA,
      monedas: ['DOP', 'USD'],
      cartera: { bruta: { DOP: '12450000.00', USD: '30000.00' }, prestamos: 412, clientes: 347 },
      solicitudes: {
        cantidad: 2,
        monto: { DOP: '45000.00', USD: '3000.00' },
        mas_antigua_dias: 2,
        filas: [
          { loan_id: 's-1', numero: 'LN-2026-0164', tipo: 'Personal', cliente: 'Altagracia Núñez', oficial: null, monto: '45000.00', moneda: 'DOP', espera: 2 },
          { loan_id: 's-2', numero: 'LN-2026-0170', tipo: 'Negocio', cliente: 'Rafael Then', oficial: null, monto: '3000.00', moneda: 'USD', espera: 1 },
        ],
      },
    } as ManagerDashboard;

    it('con dos monedas el hero y la alerta totalizan ambas y hay selector', async () => {
      getManager.mockResolvedValue(DOS);
      montar();
      const hero = (await screen.findByText('Cartera bruta')).parentElement!;
      expect(hero.querySelector('.db-hero__value')!.textContent).toBe('RD$ 12,450,000.00 · US$ 30,000.00');
      expect(screen.getByRole('link', { name: '2 solicitudes por aprobar · RD$ 45,000.00 · US$ 3,000.00' })).toBeInTheDocument();
      const tabs = screen.getByRole('tablist', { name: 'Moneda' });
      expect(within(tabs).getByRole('tab', { name: 'RD$' })).toBeInTheDocument();
      expect(within(tabs).getByRole('tab', { name: 'US$' })).toBeInTheDocument();
      // Los indicadores de una moneda dicen cuál es.
      expect(screen.getByText('PAR30 · cartera en riesgo · RD$')).toBeInTheDocument();
    });

    it('cada solicitud se ve en su moneda', async () => {
      getManager.mockResolvedValue(DOS);
      montar();
      expect(await screen.findByText('US$ 3,000.00')).toBeInTheDocument();
      expect(screen.getAllByText('RD$ 45,000.00').length).toBeGreaterThan(0);
    });

    it('elegir US$ vuelve a pedir el tablero con esa moneda y los gráficos pasan a US$', async () => {
      const user = userEvent.setup();
      getManager.mockResolvedValue(DOS);
      montar();
      await screen.findByRole('heading', { level: 2, name: 'Salud de la cartera' });
      getManager.mockResolvedValue({
        ...DOS,
        moneda: 'USD',
        par: { ...DOS.par!, '30': { pct: '100.0', saldo: '12000.00', prestamos: 1, clientes: 1 } },
        recaudado_vs_desembolsado: { recaudado: '0.00', desembolsado: '12000.00', prestamos_nuevos: 1, neto: '-12000.00' },
      });
      await user.click(within(screen.getByRole('tablist', { name: 'Moneda' })).getByRole('tab', { name: 'US$' }));
      await waitFor(() => expect(getManager).toHaveBeenLastCalledWith('month', 'USD'));
      expect(await screen.findByText('PAR30 · cartera en riesgo · US$')).toBeInTheDocument();
      expect(screen.getByText(/US\$ 12,000.00 · 1 préstamo/)).toBeInTheDocument();
      // El neto es negativo: se resta dentro de US$ y el signo no se pierde.
      expect(screen.getByText('−US$ 12,000.00')).toBeInTheDocument();
    });

    it('con una sola moneda no hay selector ni «·» en los totales', async () => {
      getManager.mockResolvedValue(COMPLETA);
      montar();
      const hero = (await screen.findByText('Cartera bruta')).parentElement!;
      expect(hero.querySelector('.db-hero__value')!.textContent).toBe('RD$ 12,450,000.00');
      expect(screen.queryByRole('tablist', { name: 'Moneda' })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: '3 solicitudes por aprobar · RD$ 380,000.00' })).toBeInTheDocument();
    });

    it('una financiera con préstamos sólo en US$ no muestra «RD$ 0»', async () => {
      getManager.mockResolvedValue({
        ...COMPLETA,
        monedas: ['DOP', 'USD'],
        cartera: { bruta: { USD: '30000.00' }, prestamos: 4, clientes: 3 },
      });
      montar();
      const hero = (await screen.findByText('Cartera bruta')).parentElement!;
      expect(hero.querySelector('.db-hero__value')!.textContent).toBe('US$ 30,000.00');
    });
    it('sin elegir no manda moneda y, si el servidor abre en US$, el PAR y los gráficos leen US$', async () => {
      getManager.mockResolvedValue({
        ...COMPLETA,
        moneda: 'USD',
        monedas: ['DOP', 'USD'],
        cartera: { bruta: { USD: '30000.00' }, prestamos: 4, clientes: 3 },
        par: { ...COMPLETA.par!, '30': { pct: '40.0', saldo: '12000.00', prestamos: 1, clientes: 1 } },
      });
      montar();
      expect(await screen.findByText('PAR30 · cartera en riesgo · US$')).toBeInTheDocument();
      expect(getManager).toHaveBeenCalledWith('month', undefined);
      expect(screen.getByText(/US\$ 12,000.00 · 1 préstamo/)).toBeInTheDocument();
      expect(screen.getByText('Cuotas programadas vs cobradas')).toBeInTheDocument();
      expect(screen.getAllByText(/US\$ 1,500,000.00/).length).toBeGreaterThan(0);
      expect(screen.getByText('Antigüedad del saldo · US$')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'US$', selected: true })).toBeInTheDocument();
    });
  });
});
