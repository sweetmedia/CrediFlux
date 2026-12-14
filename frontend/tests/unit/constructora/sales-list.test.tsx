process.env.TZ = 'America/Santo_Domingo'; // UTC-4, sin horario de verano

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { canonSale } from './fixtures';
import type { Project, Sale, SaleDraft } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/download', () => ({ downloadFile: vi.fn(), openPdf: vi.fn(), downloadPdf: vi.fn() }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    listSales: vi.fn(), listProjects: vi.fn(), listSaleDrafts: vi.fn(), deleteSaleDraft: vi.fn(),
    salesExportUrl: () => '/api/constructora/sales/export/',
  },
}));

import SalesPage from '@/app/constructora/sales/page';
import { constructoraAPI } from '@/lib/api/constructora';
import { downloadFile } from '@/lib/api/download';
import { toast } from 'sonner';

const api = vi.mocked(constructoraAPI);
const VIEW = ['constructora.sales.view'];
const CREATE = [...VIEW, 'constructora.sales.create'];

const project: Project = { id: 'p1', name: 'Residencial Gabriel III', code: 'GAB', currency: 'USD', status: 'en_venta' } as Project;
const project2: Project = { id: 'p2', name: 'Torre La Palma', code: 'PAL', currency: 'DOP', status: 'en_venta' } as Project;

function sale(over: Partial<Sale> = {}): Sale {
  const { items: _i, payments: _p, commission: _c, notify_buyer: _n, ...row } = canonSale();
  return { ...row, ...over } as Sale;
}

function mockSales(results: Sale[], count = results.length) {
  api.listSales.mockImplementation((async (params?: { status?: string; hold?: string }) => {
    const rows = results.filter((s) => (!params?.status || s.status === params.status) && (!params?.hold || s.hold_expired));
    return { count: params?.status || params?.hold ? rows.length : count, next: null, previous: null, results: rows };
  }) as never);
}

const show = (url = '/constructora/sales') => renderWithQuery(<MemoryRouter initialEntries={[url]}><SalesPage /></MemoryRouter>);
const kpi = (label: RegExp | string) => screen.getByText(label, { selector: '.cf-kpi__label' }).closest('.cf-kpi') as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  auth.current = authValue({ permissions: CREATE });
  api.listProjects.mockResolvedValue({ count: 2, next: null, previous: null, results: [project, project2] } as never);
  api.listSaleDrafts.mockResolvedValue([] as never);
  mockSales([sale()]);
});

describe('Ventas — lista', () => {
  it('sin constructora.sales.view muestra el aviso y no llama a la API', async () => {
    auth.current = authValue({ permissions: [] });
    show();
    expect(await screen.findByText('No tienes permiso para ver esta sección.')).toBeInTheDocument();
    expect(api.listSales).not.toHaveBeenCalled();
  });

  it('manda status, proyecto y búsqueda al servidor con page_size=500', async () => {
    show();
    await screen.findByText('VT-2025-0042');
    expect(api.listSales).toHaveBeenCalledWith({ page_size: 500 });

    fireEvent.click(screen.getByRole('button', { name: 'Residencial Gabriel III' }));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledWith({ page_size: 500, unit__building__project: 'p1' }));

    fireEvent.click(screen.getByRole('tab', { name: /Activa/ }));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledWith({ page_size: 500, unit__building__project: 'p1', status: 'activa' }));

    fireEvent.change(screen.getByLabelText('Buscar venta'), { target: { value: 'María' } });
    await waitFor(() =>
      expect(api.listSales).toHaveBeenCalledWith({ page_size: 500, unit__building__project: 'p1', status: 'activa', search: 'María' }),
    );
  });

  it('`?project=` deja el proyecto elegido desde el primer pedido', async () => {
    show('/constructora/sales?project=p2');
    await screen.findByText('VT-2025-0042');
    expect(api.listSales).toHaveBeenCalledWith({ page_size: 500, unit__building__project: 'p2' });
    expect(screen.getByRole('button', { name: 'Torre La Palma' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('con count 620 avisa «Mostrando 500 de 620»', async () => {
    mockSales([sale()], 620);
    show();
    await screen.findByText('VT-2025-0042');
    expect(screen.getByText(/Mostrando 1 de 620/)).toBeInTheDocument();
    mockSales(Array.from({ length: 500 }, (_, i) => sale({ id: `s${i}`, number: `VT-${i}` })), 620);
    show();
    expect(await screen.findByText(/Mostrando 500 de 620/)).toBeInTheDocument();
  });

  it('las cifras van en un renglón por moneda y nunca mezclan US$ con RD$', async () => {
    mockSales([
      sale({ id: 'a', pending_total: '17914.30', overdue_amount: '511.84', overdue_count: 1 }),
      sale({ id: 'b', number: 'VT-2', currency: 'DOP', pending_total: '1000000.00', overdue_amount: '0.00', overdue_count: 0 }),
      sale({ id: 'c', number: 'VT-3', status: 'separada', pending_total: '5000.00', overdue_amount: '0.00', overdue_count: 0 }),
    ]);
    show();
    await screen.findByText('VT-2');
    expect(within(kpi('Por cobrar · US$')).getByText('22,914.30')).toBeInTheDocument();
    expect(within(kpi('Por cobrar · RD$')).getByText('1,000,000.00')).toBeInTheDocument();
    expect(within(kpi('Atrasado · US$')).getByText('511.84')).toBeInTheDocument();
    expect(within(kpi('Ventas activas')).getByText('2')).toBeInTheDocument();
    expect(within(kpi('Separadas por confirmar')).getByText('1')).toBeInTheDocument();
  });

  it('las separadas muestran «vence el …» o «vencida», y nada si el bloqueo no vence', async () => {
    mockSales([
      sale({ id: 'a', number: 'VT-A', status: 'separada', hold_expires_on: '2026-04-12', hold_expired: false }),
      sale({ id: 'b', number: 'VT-B', status: 'separada', hold_expires_on: '2026-04-01', hold_expired: true }),
      sale({ id: 'c', number: 'VT-C', status: 'separada', hold_expires_on: null, hold_expired: false }),
    ]);
    show();
    await screen.findByText('VT-A');
    const row = (n: string) => screen.getByText(n).closest('tr') as HTMLElement;
    expect(within(row('VT-A')).getByText('vence el 12 abr')).toBeInTheDocument();
    expect(within(row('VT-B')).getByText('vencida')).toBeInTheDocument();
    expect(within(row('VT-C')).queryByText(/vence el|vencida/)).not.toBeInTheDocument();
  });

  it('el filtro «Bloqueos vencidos» manda hold=expired', async () => {
    mockSales([sale({ id: 'b', number: 'VT-B', status: 'separada', hold_expires_on: '2026-04-01', hold_expired: true }), sale()]);
    show();
    await screen.findByText('VT-B');
    fireEvent.click(screen.getByRole('button', { name: 'Bloqueos vencidos' }));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledWith({ page_size: 500, hold: 'expired' }));
    await waitFor(() => expect(screen.queryByText('VT-2025-0042')).not.toBeInTheDocument());
  });

  it('muestra el vendedor con su tipo, el co-comprador y enlaza al detalle', async () => {
    mockSales([sale({ seller_kind: 'externo', co_buyer: 'c2', co_buyer_detail: { id: 'c2', name: 'Pedro Pérez', id_type: 'cedula', id_number: '', phone: '', email: '' } })]);
    show();
    expect(await screen.findByText('externo')).toBeInTheDocument();
    expect(screen.getByText('y Pedro Pérez')).toBeInTheDocument();
    // La venta es una sola celda: el comprador enlaza al detalle y debajo va el número.
    expect(screen.getByRole('link', { name: 'María Fernández' })).toHaveAttribute('href', '/constructora/sales/sale-42');
    expect(screen.getByText('VT-2025-0042')).toBeInTheDocument();
  });

  it('Exportar descarga con los filtros puestos (sin page_size)', async () => {
    vi.mocked(downloadFile).mockResolvedValue(undefined);
    show();
    await screen.findByText('VT-2025-0042');
    fireEvent.click(screen.getByRole('button', { name: 'Residencial Gabriel III' }));
    fireEvent.click(screen.getByRole('tab', { name: /Activa/ }));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledWith(expect.objectContaining({ status: 'activa' })));
    fireEvent.click(screen.getByRole('button', { name: 'Exportar' }));
    await waitFor(() =>
      expect(downloadFile).toHaveBeenCalledWith('/api/constructora/sales/export/', { unit__building__project: 'p1', status: 'activa' }, 'ventas.csv'),
    );
  });

  it('un 400 demasiadas_filas se muestra en un aviso', async () => {
    vi.mocked(downloadFile).mockRejectedValue(new Error('Hay más de 5,000 filas: filtra para exportar.'));
    show();
    await screen.findByText('VT-2025-0042');
    fireEvent.click(screen.getByRole('button', { name: 'Exportar' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Hay más de 5,000 filas: filtra para exportar.'));
  });
});

describe('Ventas — correcciones de la revisión', () => {
  afterEach(() => vi.useRealTimers());

  it('con la lista truncada las cifras de dinero también se marcan como parciales, junto a las cifras', async () => {
    mockSales(Array.from({ length: 3 }, (_, i) => sale({ id: `s${i}`, number: `VT-${i}` })), 620);
    show();
    await screen.findByText('VT-0');
    const strip = screen.getByTestId('kpis');
    expect(within(kpi('Por cobrar')).getByText(/parcial · de las 3 mostradas/)).toBeInTheDocument();
    expect(within(kpi('Atrasado')).getByText(/parcial/)).toBeInTheDocument();
    expect(within(strip).getByText(/de 620/)).toBeInTheDocument();
  });

  it('«hoy» es la fecha local: a las 21:00 (UTC-4) un vencimiento de hoy no está atrasado', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-10T01:00:00Z') });
    mockSales([sale({ next_due_date: '2026-04-09' }), sale({ id: 'b', number: 'VT-B', next_due_date: '2026-04-08' })]);
    show();
    await screen.findByText('VT-B');
    expect(screen.getByText('9 abr 2026').className).not.toMatch(/flame/);
    expect(screen.getByText('8 abr 2026').className).toMatch(/flame/);
  });

  it('al teclear una búsqueda la tabla se queda mientras llega la nueva', async () => {
    show();
    await screen.findByText('VT-2025-0042');
    api.listSales.mockImplementation((() => new Promise(() => {})) as never);
    fireEvent.change(screen.getByLabelText('Buscar venta'), { target: { value: 'María' } });
    await waitFor(() => expect(api.listSales).toHaveBeenCalledWith(expect.objectContaining({ search: 'María' })));
    expect(screen.getByText('VT-2025-0042')).toBeInTheDocument();
    expect(screen.queryByText('Cargando…')).not.toBeInTheDocument();
  });
});

describe('Ventas — borradores', () => {
  const draft: SaleDraft = {
    id: 'd1', label: 'María Fernández · Ed. 1 · 201', data: {}, lead: null,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  };

  it('lista los borradores con «Continuar» y borra con confirmación', async () => {
    api.listSaleDrafts.mockResolvedValue([draft] as never);
    api.deleteSaleDraft.mockResolvedValue(undefined as never);
    show();
    expect(await screen.findByText('María Fernández · Ed. 1 · 201')).toBeInTheDocument();
    expect(screen.getByText(/actualizado hace un momento/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continuar' })).toHaveAttribute('href', '/constructora/sales/new?draft=d1');

    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }));
    expect(api.deleteSaleDraft).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Borrar borrador' }));
    await waitFor(() => expect(api.deleteSaleDraft).toHaveBeenCalledWith('d1'));
  });

  it('sin constructora.sales.create no hay borradores ni «Nueva venta»', async () => {
    auth.current = authValue({ permissions: VIEW });
    show();
    await screen.findByText('VT-2025-0042');
    expect(api.listSaleDrafts).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: 'Nueva venta' })).not.toBeInTheDocument();
  });
});
