import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverdueBoard, OverdueRow } from '@/lib/api/loans';

const getOverdueBoard = vi.fn();
const getCollectors = vi.fn();
const assignCollector = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: {
    getOverdueBoard: (...a: unknown[]) => getOverdueBoard(...a),
    getCollectors: (...a: unknown[]) => getCollectors(...a),
    assignCollector: (...a: unknown[]) => assignCollector(...a),
  },
}));

const sesion = vi.hoisted(() => ({
  user: { id: 1, role: 'admin', is_tenant_owner: false } as Record<string, unknown>,
  negar: new Set<string>(),
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: sesion.user, tenant: { id: 3 } }),
}));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !sesion.negar.has(code) }));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

import OverdueLoansPage from '@/app/loans/overdue/page';

const hoy = new Date();
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const HOY = iso(hoy);

const fila = (over: Partial<OverdueRow>): OverdueRow => ({
  id: 'l-1',
  numero: 'LN-2025-0001',
  cliente: 'Ana Pérez',
  customer_id: 'c-1',
  telefono: '+18095550101',
  collector: null,
  collector_name: null,
  collector_elegible: null,
  moneda: 'DOP',
  vencido: '12500.00',
  cuotas_vencidas: 3,
  mora: '1500.00',
  dias: 45,
  ultima_gestion: null,
  promesa: null,
  ...over,
});

const FILAS: OverdueRow[] = [
  fila({
    id: 'l-1',
    numero: 'LN-2025-0001',
    cliente: 'Ana Pérez',
    collector: 7,
    collector_name: 'Pedro Núñez',
    collector_elegible: true,
    ultima_gestion: { fecha: '2026-12-03', tipo: 'phone_call', tipo_label: 'Llamada', resultado_label: 'Sin respuesta' },
    promesa: { fecha: HOY, monto: '5000.00' },
  }),
  fila({ id: 'l-2', numero: 'LN-2025-0002', cliente: 'Luis Gómez', telefono: null, vencido: '8000.00', cuotas_vencidas: 2, mora: '400.00', dias: 95 }),
];

const BOARD: OverdueBoard = {
  count: 2,
  next: null,
  previous: null,
  results: FILAS,
  resumen: {
    saldo_en_riesgo: { DOP: '284600.00' },
    pct_cartera: { DOP: 2.3 },
    vencido: { DOP: '20500.00' },
    cuotas_vencidas: 5,
    mora: { DOP: '1900.00' },
    dias_promedio: 70,
    promesas: { monto: { DOP: '5000.00' }, prestamos: 1, hoy: 1 },
  },
  conteos: { todos: 2, '1-30': 0, '31-60': 1, '61-90': 0, '90+': 1, con_promesa: 1, sin_gestion: 1, sin_cobrador: 1 },
};

const COBRADORES = [
  { id: 7, nombre: 'Pedro Núñez', prestamos_asignados: 4 },
  { id: 8, nombre: 'Yudelka Díaz', prestamos_asignados: 2 },
];

function montar(ruta = '/loans/overdue', qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const router = createMemoryRouter([{ path: '/loans/overdue', element: <OverdueLoansPage /> }], { initialEntries: [ruta] });
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function movil(valor: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: valor,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const ultimaLlamada = () => getOverdueBoard.mock.calls[getOverdueBoard.mock.calls.length - 1][0];

beforeEach(() => {
  vi.clearAllMocks();
  sesion.user = { id: 1, role: 'admin', is_tenant_owner: false };
  sesion.negar = new Set();
  getOverdueBoard.mockResolvedValue(BOARD);
  getCollectors.mockResolvedValue(COBRADORES);
  assignCollector.mockResolvedValue({ actualizados: 2 });
  movil(false);
});
afterEach(() => movil(false));

describe('/loans/overdue (escritorio)', () => {
  it('pinta cabecera, KPIs y filas del tablero', async () => {
    montar();
    expect(await screen.findByText('LN-2025-0001')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Préstamos en mora' })).toBeInTheDocument();
    expect(screen.getByText('2 préstamos, 1 con promesa de pago activa.')).toBeInTheDocument();
    expect(screen.getByText('RD$ 284,600.00')).toBeInTheDocument();
    expect(screen.getByText('2.3 % de la cartera')).toBeInTheDocument();
    expect(screen.getByText('5 cuotas')).toBeInTheDocument();
    expect(screen.getByText('1 préstamos · 1 vence hoy')).toBeInTheDocument();
    const tabla = screen.getByRole('table');
    expect(within(tabla).getByText('Ana Pérez')).toBeInTheDocument();
    expect(within(tabla).getByText('Pedro Núñez')).toBeInTheDocument();
    expect(within(tabla).getByText('Sin asignar')).toBeInTheDocument();
    expect(within(tabla).getByText('Hoy')).toBeInTheDocument();
    expect(within(tabla).getByText('95').className).toContain('cf-pill--heavy-mora');
    expect(within(tabla).getByText('45').className).not.toContain('heavy');
    expect(within(tabla).getByRole('link', { name: 'LN-2025-0001' })).toHaveAttribute('href', '/loans/l-1');
  });

  it('omite el porcentaje de cartera si no hay', async () => {
    getOverdueBoard.mockResolvedValue({ ...BOARD, resumen: { ...BOARD.resumen, pct_cartera: {} } });
    montar();
    await screen.findByText('LN-2025-0001');
    expect(screen.queryByText(/de la cartera/)).not.toBeInTheDocument();
  });

  it('acciones por fila: WhatsApp, llamar y registrar pago', async () => {
    montar();
    await screen.findByText('LN-2025-0001');
    expect(screen.getByRole('link', { name: 'WhatsApp a Ana Pérez' })).toHaveAttribute('href', 'https://wa.me/18095550101');
    expect(screen.getByRole('link', { name: 'Llamar a Ana Pérez' }).getAttribute('href')).toMatch(/^tel:/);
    expect(screen.getByRole('link', { name: 'Registrar pago de Ana Pérez' })).toHaveAttribute('href', '/payments/new?loan=l-1');
    expect(screen.queryByRole('link', { name: 'WhatsApp a Luis Gómez' })).not.toBeInTheDocument();
  });

  it('el pill de tramo manda tramo=31-60', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('LN-2025-0001');
    await user.click(screen.getByRole('tab', { name: /31–60 días/ }));
    await waitFor(() => expect(ultimaLlamada().tramo).toBe('31-60'));
  });

  it('chips de sin gestión y sin cobrador, y selector de cobrador', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('LN-2025-0001');
    await user.click(screen.getByRole('button', { name: /Sin gestión 7 días/ }));
    await waitFor(() => expect(ultimaLlamada().sin_gestion).toBe(true));
    await user.click(screen.getByRole('button', { name: /Sin cobrador/ }));
    await waitFor(() => expect(ultimaLlamada().collector).toBe('none'));
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Cobrador' }), '8');
    await waitFor(() => expect(ultimaLlamada().collector).toBe('8'));
  });

  it('toma el cobrador inicial de ?collector= (viene del detalle de un usuario)', async () => {
    montar('/loans/overdue?collector=7');
    await screen.findByText('LN-2025-0001');
    expect(getOverdueBoard.mock.calls[0][0].collector).toBe('7');
    expect(screen.getByRole('combobox', { name: 'Cobrador' })).toHaveValue('7');
  });

  it('ordenar por Vencido manda ordering=-vencido', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('LN-2025-0001');
    await user.click(screen.getByRole('button', { name: /Vencido/ }));
    await waitFor(() => expect(ultimaLlamada().ordering).toBe('-vencido'));
    await user.click(screen.getByRole('button', { name: /Vencido/ }));
    await waitFor(() => expect(ultimaLlamada().ordering).toBe('vencido'));
  });

  it('la búsqueda viaja al servidor', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('LN-2025-0001');
    await user.type(screen.getByRole('searchbox', { name: /Buscar/ }), 'ana');
    await waitFor(() => expect(ultimaLlamada().search).toBe('ana'));
  });

  it('sin collections.supervise no hay casillas ni Asignar cobrador', async () => {
    sesion.negar = new Set(['collections.supervise']);
    montar();
    await screen.findByText('LN-2025-0001');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Asignar cobrador' })).not.toBeInTheDocument();
  });

  it('con dos monedas los KPI, las filas y la barra de seleccionados no mezclan monedas', async () => {
    const user = userEvent.setup();
    getOverdueBoard.mockResolvedValue({
      ...BOARD,
      results: [FILAS[0], { ...FILAS[1], moneda: 'USD', vencido: '8000.00', mora: '400.00' }],
      resumen: {
        ...BOARD.resumen,
        saldo_en_riesgo: { DOP: '284600.00', USD: '9000.00' },
        pct_cartera: { DOP: 2.3, USD: 100 },
        vencido: { DOP: '12500.00', USD: '8000.00' },
      },
    });
    montar();
    await screen.findByText('LN-2025-0001');
    expect(screen.getByText('RD$ 284,600.00 · US$ 9,000.00')).toBeInTheDocument();
    expect(screen.getByText('RD$ 2.3 % · US$ 100.0 % de la cartera')).toBeInTheDocument();
    const tabla = screen.getByRole('table');
    expect(within(tabla).getByText('US$ 8,000.00')).toBeInTheDocument();
    expect(within(tabla).getByText('RD$ 12,500.00')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Seleccionar todo' }));
    expect(screen.getByText('2 seleccionados · RD$ 12,500.00 · US$ 8,000.00')).toBeInTheDocument();
  });

  it('con mora sólo en US$ los KPI dicen US$ y no RD$ 0', async () => {
    getOverdueBoard.mockResolvedValue({
      ...BOARD,
      resumen: { ...BOARD.resumen, saldo_en_riesgo: { USD: '900.00' }, pct_cartera: { USD: 5 } },
    });
    montar();
    await screen.findByText('LN-2025-0001');
    expect(screen.getByText('US$ 900.00')).toBeInTheDocument();
    expect(screen.queryByText(/RD\$ 0 · US\$/)).not.toBeInTheDocument();
  });

  it('seleccionar muestra la barra con el total y asigna en lote', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('LN-2025-0001');
    expect(screen.queryByText(/seleccionados/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Seleccionar todo' }));
    expect(screen.getByText('2 seleccionados · RD$ 20,500.00')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Asignar cobrador' }));
    const dialogo = await screen.findByRole('dialog');
    await user.selectOptions(await within(dialogo).findByRole('combobox'), '7');
    await user.click(within(dialogo).getByRole('button', { name: 'Asignar' }));
    await waitFor(() => expect(assignCollector).toHaveBeenCalledWith(['l-1', 'l-2'], 7));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Cobrador asignado a 2 préstamos.'));
    // tras guardar se vuelve a pedir el tablero y se limpia la selección
    await waitFor(() => expect(screen.queryByText(/seleccionados/)).not.toBeInTheDocument());
    expect(getOverdueBoard.mock.calls.length).toBeGreaterThan(1);
  });

  it('Quitar cobrador pide confirmación, manda null e invalida los préstamos', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidar = vi.spyOn(qc, 'invalidateQueries');
    const user = userEvent.setup();
    montar('/loans/overdue', qc);
    await screen.findByText('LN-2025-0001');
    await user.click(screen.getByRole('checkbox', { name: 'Seleccionar Luis Gómez' }));
    await user.click(screen.getByRole('button', { name: 'Asignar cobrador' }));
    const dialogo = await screen.findByRole('dialog');
    await user.click(within(dialogo).getByRole('button', { name: 'Quitar cobrador' }));
    const confirmar = await screen.findByRole('alertdialog');
    expect(assignCollector).not.toHaveBeenCalled();
    await user.click(within(confirmar).getByRole('button', { name: 'Quitar cobrador' }));
    await waitFor(() => expect(assignCollector).toHaveBeenCalledWith(['l-2'], null));
    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ['loans'] }));
  });

  it('cancelar la confirmación de Quitar cobrador no llama al servidor', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('LN-2025-0001');
    await user.click(screen.getByRole('checkbox', { name: 'Seleccionar Luis Gómez' }));
    await user.click(screen.getByRole('button', { name: 'Asignar cobrador' }));
    const dialogo = await screen.findByRole('dialog');
    await user.click(within(dialogo).getByRole('button', { name: 'Quitar cobrador' }));
    const confirmar = await screen.findByRole('alertdialog');
    await user.click(within(confirmar).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(assignCollector).not.toHaveBeenCalled();
  });

  it('el pill de días es «más de 90» sólo pasados los 90 días, como el tramo 90+', async () => {
    getOverdueBoard.mockResolvedValue({
      ...BOARD,
      results: [fila({ id: 'a', numero: 'LN-A', cliente: 'A', dias: 90 }), fila({ id: 'b', numero: 'LN-B', cliente: 'B', dias: 91 })],
    });
    montar();
    await screen.findByText('LN-B');
    const tabla = screen.getByRole('table');
    expect(within(tabla).getByText('90').className).not.toContain('heavy');
    expect(within(tabla).getByText('91').className).toContain('cf-pill--heavy-mora');
  });

  it('un cobrador que ya no es elegible sale con «(inactivo)» en tono de mora', async () => {
    getOverdueBoard.mockResolvedValue({
      ...BOARD,
      results: [fila({ collector: 9, collector_name: 'Rosa Díaz', collector_elegible: false })],
    });
    montar();
    await screen.findByText('(inactivo)');
    const tabla = screen.getByRole('table');
    const celda = within(tabla).getByText(/Rosa Díaz/);
    expect(celda).toHaveTextContent('Rosa Díaz (inactivo)');
    expect(within(tabla).getByText('(inactivo)').className).toContain('text-flame');
  });

  it('error del servidor en el diálogo no cierra ni limpia', async () => {
    assignCollector.mockRejectedValue(new Error('x'));
    const user = userEvent.setup();
    montar();
    await screen.findByText('LN-2025-0001');
    await user.click(screen.getByRole('checkbox', { name: 'Seleccionar Luis Gómez' }));
    await user.click(screen.getByRole('button', { name: 'Asignar cobrador' }));
    const dialogo = await screen.findByRole('dialog');
    await user.selectOptions(await within(dialogo).findByRole('combobox'), '7');
    await user.click(within(dialogo).getByRole('button', { name: 'Asignar' }));
    await waitFor(() => expect(within(dialogo).getByRole('alert')).toBeInTheDocument());
    expect(screen.getByText('1 seleccionados · RD$ 8,000.00')).toBeInTheDocument();
  });

  it('error de carga muestra Reintentar', async () => {
    getOverdueBoard.mockRejectedValueOnce(new Error('boom'));
    const user = userEvent.setup();
    montar();
    const reintentar = await screen.findByRole('button', { name: 'Reintentar' });
    await user.click(reintentar);
    expect(await screen.findByText('LN-2025-0001')).toBeInTheDocument();
  });

  it('vacío, y vacío con filtro', async () => {
    getOverdueBoard.mockResolvedValue({ ...BOARD, count: 0, results: [] });
    const user = userEvent.setup();
    montar();
    expect(await screen.findByText('No hay préstamos en mora.')).toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: /Buscar/ }), 'zzz');
    expect(await screen.findByText('Ningún préstamo coincide con el filtro.')).toBeInTheDocument();
  });

  it('Mesa de cobranza sólo si el usuario ve el dashboard de Cobranza', async () => {
    sesion.user = { id: 2, role: 'cashier', is_tenant_owner: false };
    const { unmount } = montar();
    await screen.findByText('LN-2025-0001');
    expect(screen.queryByRole('link', { name: 'Mesa de cobranza' })).not.toBeInTheDocument();
    unmount();
    sesion.user = { id: 3, role: 'collection_supervisor', is_tenant_owner: false };
    montar();
    expect(await screen.findByRole('link', { name: 'Mesa de cobranza' })).toHaveAttribute('href', '/dashboard');
  });

  it('pagina de 25 en 25', async () => {
    getOverdueBoard.mockResolvedValue({ ...BOARD, count: 60, next: 'x' });
    const user = userEvent.setup();
    montar();
    await screen.findByText('LN-2025-0001');
    expect(screen.getByText('Mostrando 1–2 de 60 préstamos')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Siguiente/ }));
    await waitFor(() => expect(ultimaLlamada().page).toBe(2));
  });
});

describe('/loans/overdue (móvil)', () => {
  beforeEach(() => movil(true));

  it('muestra KPIs, chips y filas MRow', async () => {
    montar();
    expect(await screen.findByText('Ana Pérez')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('LN-2025-0001 · Pedro Núñez')).toBeInTheDocument();
    expect(screen.getByText('45 D')).toBeInTheDocument();
    expect(screen.getByText(/284,600\.00/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Ana Pérez/ })).toHaveAttribute('href', '/loans/l-1');
  });

  it('el cobrador no elegible también sale marcado en móvil', async () => {
    getOverdueBoard.mockResolvedValue({
      ...BOARD,
      results: [fila({ collector: 9, collector_name: 'Rosa Díaz', collector_elegible: false })],
    });
    montar();
    expect(await screen.findByText('(inactivo)')).toBeInTheDocument();
    expect(screen.getByText(/Rosa Díaz/)).toBeInTheDocument();
  });

  it('?collector=<id> muestra un chip con el cobrador que se puede quitar', async () => {
    const user = userEvent.setup();
    montar('/loans/overdue?collector=7');
    await screen.findByText('Ana Pérez');
    expect(ultimaLlamada().collector).toBe('7');
    const quitar = await screen.findByRole('button', { name: 'Quitar filtro de cobrador: Pedro Núñez' });
    await user.click(quitar);
    await waitFor(() => expect(ultimaLlamada().collector).toBeUndefined());
    expect(screen.queryByRole('button', { name: /Quitar filtro de cobrador/ })).not.toBeInTheDocument();
  });

  it('un chip de tramo filtra y Ver más pide la página 2', async () => {
    getOverdueBoard.mockResolvedValue({ ...BOARD, count: 60, next: 'x' });
    const user = userEvent.setup();
    montar();
    await screen.findByText('Ana Pérez');
    await user.click(screen.getByRole('tab', { name: /31–60/ }));
    await waitFor(() => expect(ultimaLlamada().tramo).toBe('31-60'));
    await user.click(await screen.findByRole('button', { name: 'Ver más' }));
    await waitFor(() => expect(ultimaLlamada().page).toBe(2));
  });
});
