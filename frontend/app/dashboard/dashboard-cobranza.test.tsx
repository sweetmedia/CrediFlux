import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollectionsDashboard, ManagerDashboard } from '@/types';

const getManager = vi.fn();
const getCollections = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  dashboardAPI: {
    getManager: (...a: unknown[]) => getManager(...a),
    getCollections: (...a: unknown[]) => getCollections(...a),
  },
}));

const sesion = vi.hoisted(() => ({
  user: { id: 9, first_name: 'María', role: 'collector', is_tenant_owner: false } as Record<string, unknown>,
  permisos: new Set<string>(),
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: sesion.user, tenant: { id: 3 } }),
}));
vi.mock('@/lib/permissions', () => ({
  useCan: () => (code: string) => !!sesion.user.is_tenant_owner || sesion.permisos.has(code),
}));

import DashboardPage from '@/app/dashboard/page';

const GERENCIA: ManagerDashboard = {
  periodo: { clave: 'month', inicio: '2026-12-01', fin: '2026-12-31' },
  generado: '2026-12-05T16:40:00-04:00',
  moneda: 'DOP',
  monedas: ['DOP'],
};

const fila = (
  prioridad: number,
  cliente: string,
  vencido: string,
  accion: CollectionsDashboard['cola']['filas'][number]['accion'],
  extra: Partial<CollectionsDashboard['cola']['filas'][number]> = {},
) => ({
  prioridad,
  loan_id: `l-${prioridad}`,
  numero: `LN-2025-01${String(prioridad).padStart(2, '0')}`,
  cliente,
  motivo: 'Promesa vence hoy',
  detalle: '12 días de atraso',
  vencido,
  accion,
  telefono: '809-555-0101',
  ...extra,
});

const COBRANZA: CollectionsDashboard = {
  periodo: { clave: 'today', inicio: '2026-12-05', fin: '2026-12-05' },
  generado: '2026-12-05T16:40:00-04:00',
  moneda: 'DOP',
  monedas: ['DOP'],
  vencido: { monto: { DOP: '214800.00' }, cuotas: 49, prestamos: 40, prestamos_30: 18 },
  eficiencia: { exigible: '412500.00', cobrado: '376200.00', pct: '91.2' },
  eficiencia_financiera: { exigible: '412500.00', cobrado: '376200.00', pct: '91.2' },
  promesas_cumplidas: { cumplidas: 29, vencidas: 38, pct: '76.3', rotas_ayer: 2 },
  prestamos_en_gestion: { prestamos: 64, clientes: 58 },
  alertas: {
    sin_gestion: {
      cantidad: 5,
      vencido: { DOP: '55175.50' },
      filas: [
        { loan_id: 'l-5', numero: 'LN-2025-0072', cliente: 'Manuel Jiménez', dias_atraso: 52, vencido: '18450.00' },
        { loan_id: 'l-6', numero: 'LN-2025-0181', cliente: 'Yokasta Mejía', dias_atraso: 45, vencido: '12300.00' },
      ],
    },
    escalados: {
      cantidad: 1,
      vencido: { DOP: '15488.89' },
      filas: [
        {
          loan_id: 'l-4',
          numero: 'LN-2026-0045',
          cliente: 'Francisco Ureña',
          contacto_id: 'c-1',
          fecha: '2026-12-03',
          dias_atraso: 40,
          vencido: '15488.89',
          visita_fallida: { fecha: '2026-12-05', resultado: 'no_answer' },
        },
      ],
    },
    promesas_hoy: {
      cantidad: 3,
      vencido: { DOP: '14300.00' },
      filas: [
        { loan_id: 'l-1', numero: 'LN-2025-0119', cliente: 'Daniela Rosario', vencido: '6200.00' },
        { loan_id: 'l-2', numero: 'LN-2025-0150', cliente: 'Joaquín Peralta', vencido: '4200.00' },
        { loan_id: 'l-3', numero: 'LN-2025-0222', cliente: 'Isabel Reyes', vencido: '3900.00' },
      ],
    },
    rotas_ayer: {
      cantidad: 2,
      vencido: { DOP: '8700.00' },
      filas: [
        { loan_id: 'l-10', numero: 'LN-2025-0133', cliente: 'Héctor Guzmán', vencido: '3500.00' },
        { loan_id: 'l-11', numero: 'LN-2025-0128', cliente: 'Carmen Polanco', vencido: '5200.00' },
      ],
    },
  },
  cola: {
    total: 25,
    en_juego: { DOP: '97914.39' },
    filas: [
      fila(1, 'Daniela Rosario', '6200.00', 'whatsapp', { telefono: '(809) 555-0101' }),
      fila(2, 'Joaquín Peralta', '4200.00', 'llamar'),
      fila(3, 'Francisco Ureña', '15488.89', 'reprogramar', { motivo: 'Visita fallida hoy', detalle: '40 días de atraso' }),
      fila(4, 'Manuel Jiménez', '18450.00', 'visitar', { motivo: '9 días sin gestión', detalle: '52 días de atraso', telefono: null }),
      fila(5, 'Tomás Vargas', '4250.00', 'registrar_pago', { motivo: 'Cuota de hoy', detalle: 'Al día' }),
    ],
  },
  cuotas_hoy: {
    total: '30297.27',
    cobrado: '11916.67',
    cuotas: 5,
    cobradas: 2,
    filas: [
      { loan_id: 'l-20', numero: 'LN-2025-0201', cliente: 'Elena Vargas', monto: '5416.67', cobrada_a: '09:12:00' },
      { loan_id: 'l-5', numero: 'LN-2025-0204', cliente: 'Tomás Vargas', monto: '4250.00', cobrada_a: null },
    ],
  },
  mora_por_tramo: [
    { tramo: '1_30', cuotas: 31, monto: '98300.00', pct: '45.8' },
    { tramo: '31_60', cuotas: 11, monto: '62150.00', pct: '28.9' },
    { tramo: '61_90', cuotas: 4, monto: '29400.00', pct: '13.7' },
    { tramo: '90_mas', cuotas: 3, monto: '24950.00', pct: '11.6' },
  ],
  gestiones_semana: {
    dias: [
      { dia: '2026-12-01', gestiones: 18, contactados: 13 },
      { dia: '2026-12-02', gestiones: 21, contactados: 15 },
      { dia: '2026-12-03', gestiones: 16, contactados: 11 },
      { dia: '2026-12-04', gestiones: 17, contactados: 12 },
      { dia: '2026-12-05', gestiones: 14, contactados: 10 },
    ],
    gestiones: 86,
    contactados: 61,
    tasa_contacto: '70.9',
  },
  promesas_por_semana: {
    semanas: [
      { desde: '2026-11-08', hasta: '2026-11-14', vencidas: 9, cumplidas: 7 },
      { desde: '2026-11-15', hasta: '2026-11-21', vencidas: 8, cumplidas: 6 },
      { desde: '2026-11-22', hasta: '2026-11-28', vencidas: 10, cumplidas: 8 },
      { desde: '2026-11-29', hasta: '2026-12-04', vencidas: 11, cumplidas: 8 },
    ],
    vencidas: 38,
    cumplidas: 29,
    cumplimiento: '76.3',
  },
};

const VACIO: CollectionsDashboard = {
  ...COBRANZA,
  vencido: { monto: {}, cuotas: 0, prestamos: 0, prestamos_30: 0 },
  eficiencia: { exigible: '0.00', cobrado: '0.00', pct: null },
  eficiencia_financiera: { exigible: '0.00', cobrado: '0.00', pct: null },
  promesas_cumplidas: { cumplidas: 0, vencidas: 0, pct: null, rotas_ayer: 0 },
  prestamos_en_gestion: { prestamos: 0, clientes: 0 },
  alertas: {
    sin_gestion: { cantidad: 0, vencido: {}, filas: [] },
    escalados: { cantidad: 0, vencido: {}, filas: [] },
    promesas_hoy: { cantidad: 0, vencido: {}, filas: [] },
    rotas_ayer: { cantidad: 0, vencido: {}, filas: [] },
  },
  cola: { total: 0, en_juego: {}, filas: [] },
  cuotas_hoy: { total: '0.00', cobrado: '0.00', cuotas: 0, cobradas: 0, filas: [] },
  mora_por_tramo: COBRANZA.mora_por_tramo.map((t) => ({ ...t, cuotas: 0, monto: '0.00', pct: null })),
  gestiones_semana: {
    dias: COBRANZA.gestiones_semana.dias.map((d) => ({ ...d, gestiones: 0, contactados: 0 })),
    gestiones: 0,
    contactados: 0,
    tasa_contacto: null,
  },
  promesas_por_semana: {
    semanas: COBRANZA.promesas_por_semana.semanas.map((s) => ({ ...s, vencidas: 0, cumplidas: 0 })),
    vencidas: 0,
    cumplidas: 0,
    cumplimiento: null,
  },
};

const porTexto = (t: string) => (_: string, el: Element | null) =>
  !!el && el.textContent === t && Array.from(el.children).every((c) => c.textContent !== t);

function montar(url = '/dashboard') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/dashboard', element: <DashboardPage /> },
      { path: '*', element: <p>otra página</p> },
    ],
    { initialEntries: [url] },
  );
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const COBRADOR = ['collections.view', 'collections.contacts', 'payments.create'];

beforeEach(() => {
  getManager.mockReset();
  getCollections.mockReset();
  getManager.mockResolvedValue(GERENCIA);
  getCollections.mockResolvedValue(COBRANZA);
  sesion.user = { id: 9, first_name: 'María', role: 'collector', is_tenant_owner: false };
  sesion.permisos = new Set(COBRADOR);
});

/** Nombres de cliente de la cola, en el orden en que se ven. */
function clientesDeLaCola() {
  const tabla = screen.getByRole('table', { name: 'Cola de gestiones' });
  return within(tabla)
    .getAllByRole('row')
    .slice(1)
    .map((r) => within(r).getAllByRole('cell')[1].querySelector('a')?.textContent);
}

describe('Dashboard según el rol', () => {
  it('a un cobrador le muestra Cobranza', async () => {
    montar();
    expect(await screen.findByRole('heading', { level: 2, name: 'Cartera de cobro' })).toBeInTheDocument();
    expect(screen.getByText(/— Cobranza$/)).toBeInTheDocument();
    expect(getCollections).toHaveBeenCalledWith('today', undefined);
    expect(getManager).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: 'Ver Gerencia' })).not.toBeInTheDocument();
  });

  it('a un cajero le muestra Gerencia', async () => {
    sesion.user = { id: 4, first_name: 'Luis', role: 'cashier', is_tenant_owner: false };
    sesion.permisos = new Set(['collections.view', 'payments.create']);
    montar();
    expect(await screen.findByText(/— Gerencia$/)).toBeInTheDocument();
    expect(getManager).toHaveBeenCalled();
    expect(getCollections).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: 'Ver Cobranza' })).not.toBeInTheDocument();
  });

  it('el dueño ve Gerencia y alterna a Cobranza con ?vista=cobranza', async () => {
    const user = userEvent.setup();
    sesion.user = { id: 1, first_name: 'Juan', role: 'admin', is_tenant_owner: true };
    const router = montar();
    const ver = await screen.findByRole('link', { name: 'Ver Cobranza' });
    expect(ver).toHaveAttribute('href', '/dashboard?vista=cobranza');
    await user.click(ver);
    expect(await screen.findByRole('heading', { level: 2, name: 'Cartera de cobro' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('?vista=cobranza');
    expect(screen.getByRole('link', { name: 'Ver Gerencia' })).toHaveAttribute('href', '/dashboard?vista=gerencia');
  });

  it('?vista=cobranza no sirve a quien no puede alternar', async () => {
    sesion.user = { id: 4, first_name: 'Luis', role: 'cashier', is_tenant_owner: false };
    sesion.permisos = new Set(['collections.view']);
    montar('/dashboard?vista=cobranza');
    expect(await screen.findByText(/— Gerencia$/)).toBeInTheDocument();
    expect(getCollections).not.toHaveBeenCalled();
  });
});

describe('Dashboard de Cobranza', () => {
  it('pinta los cuatro bloques con datos reales', async () => {
    montar();
    await screen.findByRole('heading', { level: 2, name: 'Cartera de cobro' });

    // Cabecera
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getByText(/^Buen(os|as) (días|tardes|noches), María\./)).toBeInTheDocument();
    expect(screen.getByText(/Hoy vencen 3 promesas de pago/)).toBeInTheDocument();
    expect(screen.getByText(/5 préstamos con más de 30 días de atraso llevan 7 días o más sin gestión/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'La cola tiene 25 gestiones' })).toHaveAttribute('href', '#s03');
    expect(screen.getByRole('link', { name: 'Registrar gestión' })).toHaveAttribute('href', '/collections/contacts/new');
    expect(screen.getAllByRole('link', { name: 'Registrar pago' })[0]).toHaveAttribute('href', '/payments/new');

    // 01
    expect(screen.getByText('Préstamos en gestión')).toBeInTheDocument();
    expect(screen.getByText('64')).toBeInTheDocument();
    expect(screen.getByText(porTexto('64 préstamos (58 clientes) · 18 préstamos con más de 30 días de atraso'))).toBeInTheDocument();
    expect(screen.getByText('Saldo vencido')).toBeInTheDocument();
    expect(screen.getByText('RD$ 214,800.00')).toBeInTheDocument();
    expect(screen.getByText('Eficiencia de cobro · hoy')).toBeInTheDocument();
    expect(screen.getByText('91.2 %')).toBeInTheDocument();
    expect(screen.getByText('Igual que la financiera')).toBeInTheDocument();
    expect(screen.getByText('Promesas cumplidas · 30 días')).toBeInTheDocument();
    expect(screen.getAllByText('76.3 %').length).toBeGreaterThan(0);
    expect(screen.getByText(porTexto('29 de 38 promesas vencidas · 2 rotas ayer'))).toBeInTheDocument();
    expect(screen.queryByText(/Recuperación/)).not.toBeInTheDocument();

    // 02
    expect(screen.getByRole('heading', { level: 2, name: 'Requiere atención' })).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: '5 préstamos +30 días sin gestión en 7 días · RD$ 55,175.50 vencido' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Francisco Ureña · escalado, visita fallida hoy' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reprogramar visita' })).toHaveAttribute('href', '/collections/contacts/new?loan=l-4');
    expect(screen.getByRole('link', { name: '3 promesas de pago vencen hoy · RD$ 14,300.00 vencido' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '2 promesas rotas ayer' })).toBeInTheDocument();

    // 03
    expect(screen.getByRole('heading', { level: 2, name: 'Qué hago ahora' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Cola de gestiones' })).toBeInTheDocument();
    expect(screen.getByText(porTexto('25 pendientes · RD$ 97,914.39 en juego'))).toBeInTheDocument();
    expect(screen.getByText(/Se muestran las primeras 5 de 25/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Cuotas de hoy' })).toBeInTheDocument();
    expect(screen.getByText('Cobrada 09:12')).toBeInTheDocument();
    expect(screen.queryByText(/Cobradores en ruta/)).not.toBeInTheDocument();

    // 04
    expect(screen.getByRole('heading', { level: 2, name: 'Análisis' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Mora por tramo' })).toBeInTheDocument();
    expect(screen.getByText('RD$ 98,300.00')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Gestiones de la semana' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Promesas por semana' })).toBeInTheDocument();
    expect(screen.getAllByText('Ver los datos del gráfico')).toHaveLength(2);

    const texto = document.body.textContent ?? '';
    for (const prohibido of ['Ruta', 'Cierre del día', 'Finanzas', 'clientes en mora', 'USD']) {
      expect(texto).not.toContain(prohibido);
    }
  });

  it('cada fila de la cola lleva su acción', async () => {
    montar();
    const tabla = await screen.findByRole('table', { name: 'Cola de gestiones' });
    const filaDe = (cliente: string) => within(tabla).getByRole('link', { name: cliente }).closest('tr')!;

    expect(within(filaDe('Daniela Rosario')).getByRole('link', { name: /WhatsApp/ })).toHaveAttribute(
      'href',
      'https://wa.me/18095550101',
    );
    expect(within(filaDe('Joaquín Peralta')).getByRole('link', { name: /Llamar/ })).toHaveAttribute('href', 'tel:8095550101');
    expect(within(filaDe('Francisco Ureña')).getByRole('link', { name: /Reprogramar/ })).toHaveAttribute(
      'href',
      '/collections/contacts/new?loan=l-3',
    );
    expect(within(filaDe('Manuel Jiménez')).getByRole('link', { name: /Visitar/ })).toHaveAttribute(
      'href',
      '/collections/contacts/new?loan=l-4',
    );
    expect(within(filaDe('Tomás Vargas')).getByRole('link', { name: /Registrar pago/ })).toHaveAttribute(
      'href',
      '/payments/new?loan=l-5',
    );
  });

  it('sin teléfono, «Llamar» cae a «Visitar»', async () => {
    getCollections.mockResolvedValue({
      ...COBRANZA,
      cola: { ...COBRANZA.cola, filas: [fila(1, 'Ana Sin Teléfono', '100.00', 'llamar', { telefono: null })] },
    });
    montar();
    const tabla = await screen.findByRole('table', { name: 'Cola de gestiones' });
    expect(within(tabla).queryByRole('link', { name: /Llamar/ })).not.toBeInTheDocument();
    expect(within(tabla).getByRole('link', { name: /Visitar/ })).toHaveAttribute('href', '/collections/contacts/new?loan=l-1');
  });

  it('la cola se ordena por «Vencido» sólo entre las filas cargadas', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByRole('table', { name: 'Cola de gestiones' });
    expect(clientesDeLaCola()).toEqual(['Daniela Rosario', 'Joaquín Peralta', 'Francisco Ureña', 'Manuel Jiménez', 'Tomás Vargas']);
    const callsAntes = getCollections.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Vencido' }));
    expect(clientesDeLaCola()).toEqual(['Joaquín Peralta', 'Tomás Vargas', 'Daniela Rosario', 'Francisco Ureña', 'Manuel Jiménez']);
    await user.click(screen.getByRole('button', { name: 'Vencido' }));
    expect(clientesDeLaCola()[0]).toBe('Manuel Jiménez');
    expect(getCollections.mock.calls.length).toBe(callsAntes);
  });

  it('sin permiso de pagos no hay «Registrar pago»', async () => {
    sesion.permisos = new Set(['collections.view']);
    montar();
    await screen.findByRole('table', { name: 'Cola de gestiones' });
    expect(screen.queryByRole('link', { name: /Registrar pago/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Registrar gestión' })).not.toBeInTheDocument();
  });

  it('sin payments.view el servidor no manda eficiencia ni cuotas de hoy y la pantalla se pinta sin ellas', async () => {
    sesion.permisos = new Set(['collections.view']);
    const { eficiencia: _e, eficiencia_financiera: _f, cuotas_hoy: _c, ...sinPagos } = COBRANZA;
    getCollections.mockResolvedValue(sinPagos);
    montar();
    expect(await screen.findByRole('heading', { level: 2, name: 'Cartera de cobro' })).toBeInTheDocument();
    expect(screen.getByText('Préstamos en gestión')).toBeInTheDocument();
    expect(screen.getByText('Promesas cumplidas · 30 días')).toBeInTheDocument();
    expect(screen.queryByText(/Eficiencia de cobro/)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Cuotas de hoy' })).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Cola de gestiones' })).toBeInTheDocument();
  });

  it('dashboard-empty: sin datos se ve «No hay gestiones pendientes» y los gráficos vacíos', async () => {
    getCollections.mockResolvedValue(VACIO);
    montar();
    expect(await screen.findByText('No hay gestiones pendientes')).toBeInTheDocument();
    expect(screen.getAllByText('Sin datos para este periodo')).toHaveLength(3);
    expect(screen.getByText('Nada urgente ahora.')).toBeInTheDocument();
    expect(screen.getByText('Sin cuotas exigibles en el periodo')).toBeInTheDocument();
  });

  it('cambiar a «Semana» pide period=week', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { level: 2, name: 'Cartera de cobro' });
    getCollections.mockResolvedValue({ ...COBRANZA, periodo: { clave: 'week', inicio: '2026-11-30', fin: '2026-12-06' } });
    await user.click(within(screen.getByRole('tablist', { name: 'Periodo de los indicadores' })).getByRole('tab', { name: 'Semana' }));
    await waitFor(() => expect(getCollections).toHaveBeenLastCalledWith('week', undefined));
    expect(await screen.findByText('Eficiencia de cobro · semana')).toBeInTheDocument();
  });

  it('un escalado sin fila de detalle se nombra «1 préstamo escalado», en singular', async () => {
    const escalados = (cantidad: number, filas: unknown[]) => ({
      ...COBRANZA,
      alertas: { ...COBRANZA.alertas, escalados: { cantidad, vencido: { DOP: '15488.89' }, filas } },
    });
    getCollections.mockResolvedValue(escalados(1, []));
    montar();
    expect(
      await screen.findByRole('link', { name: '1 préstamo escalado sin resolver · RD$ 15,488.89 vencido' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Revísalo en Gestiones.')).toBeInTheDocument();
  });

  it('dos escalados se nombran en plural', async () => {
    const fila = COBRANZA.alertas.escalados.filas[0];
    getCollections.mockResolvedValue({
      ...COBRANZA,
      alertas: {
        ...COBRANZA.alertas,
        escalados: { cantidad: 2, vencido: { DOP: '20000.00' }, filas: [fila, { ...fila, loan_id: 'l-9', cliente: 'Rosa Peña' }] },
      },
    });
    montar();
    expect(
      await screen.findByRole('link', { name: '2 préstamos escalados sin resolver · RD$ 20,000.00 vencido' }),
    ).toBeInTheDocument();
  });

  it('si la financiera cobra distinto, muestra la diferencia en puntos', async () => {
    getCollections.mockResolvedValue({
      ...COBRANZA,
      eficiencia_financiera: { exigible: '500000.00', cobrado: '469000.00', pct: '93.8' },
    });
    montar();
    expect(await screen.findByText('−2.6 pts vs la financiera (93.8 %)')).toBeInTheDocument();
  });
});

describe('Dashboard de Cobranza por moneda', () => {
  const DOS: CollectionsDashboard = {
    ...COBRANZA,
    monedas: ['DOP', 'USD'],
    vencido: { ...COBRANZA.vencido, monto: { DOP: '214800.00', USD: '3000.00' } },
    alertas: {
      ...COBRANZA.alertas,
      promesas_hoy: {
        cantidad: 2,
        vencido: { DOP: '6200.00', USD: '900.00' },
        filas: [
          { loan_id: 'l-1', numero: 'LN-2025-0119', cliente: 'Daniela Rosario', moneda: 'DOP', vencido: '6200.00' },
          { loan_id: 'l-2', numero: 'LN-2026-0007', cliente: 'Joaquín Peralta', moneda: 'USD', vencido: '900.00' },
        ],
      },
    },
    cola: {
      total: 2,
      en_juego: { DOP: '6200.00', USD: '900.00' },
      filas: [
        fila(1, 'Daniela Rosario', '6200.00', 'llamar', { moneda: 'DOP' }),
        fila(2, 'Joaquín Peralta', '900.00', 'llamar', { moneda: 'USD' }),
      ],
    },
  };

  it('con dos monedas los totales las muestran todas, cada fila va en la suya y hay selector', async () => {
    getCollections.mockResolvedValue(DOS);
    montar();
    expect(await screen.findByText('RD$ 214,800.00 · US$ 3,000.00')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: '2 promesas de pago vencen hoy · RD$ 6,200.00 · US$ 900.00 vencido' }),
    ).toBeInTheDocument();
    expect(screen.getByText(porTexto('2 pendientes · RD$ 6,200.00 · US$ 900.00 en juego'))).toBeInTheDocument();
    const tabla = screen.getByRole('table', { name: 'Cola de gestiones' });
    expect(within(tabla).getByText('US$ 900.00')).toBeInTheDocument();
    expect(within(tabla).getByText('RD$ 6,200.00')).toBeInTheDocument();
    const tabs = screen.getByRole('tablist', { name: 'Moneda' });
    expect(within(tabs).getByRole('tab', { name: 'RD$' })).toBeInTheDocument();
    expect(within(tabs).getByRole('tab', { name: 'US$' })).toBeInTheDocument();
    // Los indicadores de una moneda dicen cuál es.
    expect(screen.getByText('Eficiencia de cobro · hoy · RD$')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Mora por tramo · RD$' })).toBeInTheDocument();
  });

  it('elegir US$ vuelve a pedir el tablero con esa moneda y la mora y la eficiencia pasan a US$', async () => {
    const user = userEvent.setup();
    getCollections.mockResolvedValue(DOS);
    montar();
    await screen.findByRole('heading', { level: 2, name: 'Cartera de cobro' });
    getCollections.mockResolvedValue({
      ...DOS,
      moneda: 'USD',
      eficiencia: { exigible: '1000.00', cobrado: '400.00', pct: '40.0' },
      eficiencia_financiera: { exigible: '1000.00', cobrado: '400.00', pct: '40.0' },
      mora_por_tramo: [
        { tramo: '1_30', cuotas: 2, monto: '3000.00', pct: '100.0' },
        { tramo: '31_60', cuotas: 0, monto: '0.00', pct: '0.0' },
        { tramo: '61_90', cuotas: 0, monto: '0.00', pct: '0.0' },
        { tramo: '90_mas', cuotas: 0, monto: '0.00', pct: '0.0' },
      ],
    });
    await user.click(within(screen.getByRole('tablist', { name: 'Moneda' })).getByRole('tab', { name: 'US$' }));
    await waitFor(() => expect(getCollections).toHaveBeenLastCalledWith('today', 'USD'));
    expect(await screen.findByText('Eficiencia de cobro · hoy · US$')).toBeInTheDocument();
    expect(screen.getByText('US$ 400.00 de US$ 1,000.00 exigible')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Mora por tramo · US$' })).toBeInTheDocument();
    expect(screen.getAllByText('US$ 3,000.00').length).toBeGreaterThan(0);
  });

  it('con una sola moneda no hay selector ni «·» en los totales', async () => {
    montar();
    expect(await screen.findByText('RD$ 214,800.00')).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: 'Moneda' })).not.toBeInTheDocument();
    expect(screen.getByText('Eficiencia de cobro · hoy')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Mora por tramo' })).toBeInTheDocument();
  });

  it('una financiera con préstamos sólo en US$ no muestra «RD$ 0»', async () => {
    getCollections.mockResolvedValue({
      ...COBRANZA,
      moneda: 'USD',
      monedas: ['DOP', 'USD'],
      vencido: { ...COBRANZA.vencido, monto: { USD: '3000.00' } },
    });
    montar();
    expect(await screen.findByText('US$ 3,000.00')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'US$', selected: true })).toBeInTheDocument();
  });
});
