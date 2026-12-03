import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { canonSale } from './fixtures';
import type { Project, ProjectSummary } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: { listProjects: vi.fn(), projectsSummary: vi.fn(), listSales: vi.fn() },
}));

import ProjectsPage from '@/app/constructora/projects/page';
import { constructoraAPI } from '@/lib/api/constructora';

const ALL = [
  'constructora.projects.view', 'constructora.projects.manage',
  'constructora.sales.view', 'constructora.sales.create',
];

function setAuth(permissions: string[] = ALL) {
  auth.current = authValue({ permissions });
}

function project(over: Partial<Project> = {}): Project {
  return {
    id: 'p1', name: 'Residencial Gabriel III', code: 'GAB', location: 'Santiago', photo: null,
    currency: 'USD', status: 'en_venta', delivery_date: '2029-12-30',
    default_initial_pct: '25.00', default_reservation: '1000.00', default_signing: '2000.00',
    default_installments: 40, base_price: null, price_per_floor: null, min_installment: null,
    publish_price: true, notify_channel: 'ambos', commission_enabled: false, commission_type: '',
    commission_value: null, commission_earned_on: '', notify_buyer: true,
    created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z', ...over,
  };
}

function summary(over: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    project: 'p1', currency: 'USD', units: { total: 72, disponible: 28, bloqueada: 3, vendida: 41 },
    min_available_price: '128894.00', sold_amount: '5689274.00', active_sales: 41,
    receivable: '846310.25', overdue_amount: '2743.34', overdue_count: 5, ...over,
  };
}

function mockData(projects: Project[], rows: ProjectSummary[], sales = [] as ReturnType<typeof canonSale>[]) {
  vi.mocked(constructoraAPI.listProjects).mockResolvedValue({ count: projects.length, next: null, previous: null, results: projects } as never);
  vi.mocked(constructoraAPI.projectsSummary).mockResolvedValue(rows as never);
  vi.mocked(constructoraAPI.listSales).mockResolvedValue({ count: sales.length, next: null, previous: null, results: sales } as never);
}

const show = () => renderWithQuery(<MemoryRouter><ProjectsPage /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  setAuth();
});

describe('Proyectos — lista', () => {
  it('pinta una tarjeta por proyecto con el vendido en su moneda', async () => {
    mockData([project()], [summary()]);
    show();
    const card = await screen.findByRole('article');
    expect(within(card).getByText('Residencial Gabriel III')).toBeInTheDocument();
    expect(within(card).getByText('US$ 5,689,274.00')).toBeInTheDocument();
    expect(within(card).getByText('US$ 846,310.25')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Ver unidades' })).toHaveAttribute('href', '/constructora/projects/p1');
    expect(within(card).getByRole('link', { name: 'Ventas' })).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Nueva venta' })).toBeInTheDocument();
  });

  it('con un proyecto en US$ y otro en RD$ hay dos renglones de total, sin mezclar monedas', async () => {
    mockData(
      [project(), project({ id: 'p2', name: 'Torre Peso', code: 'TP', currency: 'DOP' })],
      [summary(), summary({ project: 'p2', currency: 'DOP', sold_amount: '1000.00', receivable: '500.00', overdue_amount: '0.00', overdue_count: 0 })],
    );
    show();
    await screen.findAllByRole('article');
    const rows = screen.getAllByRole('group', { name: /Total en venta/ });
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('US$ 5,689,274.00')).toBeInTheDocument();
    expect(within(rows[1]).getByText('RD$ 1,000.00')).toBeInTheDocument();
  });

  it('sin constructora.sales.view no aparecen «Por cobrar» ni «Atrasado» (ni Ventas)', async () => {
    setAuth(['constructora.projects.view']);
    mockData([project()], [summary({ sold_amount: null, active_sales: null, receivable: null, overdue_amount: null, overdue_count: null })]);
    show();
    await screen.findByRole('article');
    expect(screen.queryByText(/Por cobrar/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Atrasad/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ventas' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Nueva venta' })).not.toBeInTheDocument();
    expect(screen.queryByText('Unidades bloqueadas')).not.toBeInTheDocument();
    expect(constructoraAPI.listSales).not.toHaveBeenCalled();
  });

  it('sin constructora.projects.manage no hay «Nuevo proyecto»', async () => {
    setAuth(['constructora.projects.view', 'constructora.sales.view']);
    mockData([project()], [summary()]);
    show();
    await screen.findByRole('article');
    expect(screen.queryByRole('link', { name: 'Nuevo proyecto' })).not.toBeInTheDocument();
  });

  it('con permiso, «Nuevo proyecto» lleva al formulario', async () => {
    mockData([project()], [summary()]);
    show();
    await screen.findByRole('article');
    expect(screen.getByRole('link', { name: 'Nuevo proyecto' })).toHaveAttribute('href', '/constructora/projects/new');
  });

  it('lista vacía muestra cf-empty con el botón de crear', async () => {
    mockData([], []);
    const { container } = show();
    await screen.findByText('Todavía no hay proyectos');
    expect(container.querySelector('.cf-empty')).not.toBeNull();
    expect(within(container.querySelector('.cf-empty') as HTMLElement).getByRole('link', { name: 'Nuevo proyecto' }))
      .toHaveAttribute('href', '/constructora/projects/new');
  });

  it('las pestañas filtran por estado', async () => {
    mockData(
      [project(), project({ id: 'p3', name: 'Torre Cerrada', code: 'TC', status: 'cerrado' })],
      [summary(), summary({ project: 'p3' })],
    );
    show();
    await screen.findByRole('article');
    expect(screen.queryByText('Torre Cerrada')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Cerrados/ }));
    expect(screen.getByText('Torre Cerrada')).toBeInTheDocument();
    expect(screen.queryByText('Residencial Gabriel III')).not.toBeInTheDocument();
  });

  it('avisa cuando hay más proyectos de los recibidos', async () => {
    vi.mocked(constructoraAPI.listProjects).mockResolvedValue({ count: 731, next: null, previous: null, results: [project()] } as never);
    vi.mocked(constructoraAPI.projectsSummary).mockResolvedValue([summary()] as never);
    vi.mocked(constructoraAPI.listSales).mockResolvedValue({ count: 0, next: null, previous: null, results: [] } as never);
    show();
    expect(await screen.findByText('Mostrando 1 de 731 — filtra para ver el resto')).toBeInTheDocument();
    expect(constructoraAPI.listProjects).toHaveBeenCalledWith({ page_size: 500 });
  });

  it('la tabla de bloqueadas lista las ventas separadas y ordena por cabecera', async () => {
    mockData([project()], [summary()], [
      canonSale({ id: 's-b', unit_number: '504', customer_name: 'Zoila Peña', status: 'separada', reservation_date: '2026-04-12' }),
      canonSale({ id: 's-a', unit_number: '201', customer_name: 'Ana Rosario', status: 'separada', reservation_date: '2026-04-20' }),
    ]);
    show();
    await screen.findByText('Zoila Peña');
    expect(constructoraAPI.listSales).toHaveBeenCalledWith({ status: 'separada', page_size: 500 });
    const names = () => screen.getAllByRole('row').slice(1).map((r) => (within(r).getAllByRole('cell')[1].querySelector('span') as HTMLElement).textContent);
    fireEvent.click(screen.getByRole('button', { name: /Interesado/ }));
    expect(names()).toEqual(['Ana Rosario', 'Zoila Peña']);
    fireEvent.click(screen.getByRole('button', { name: /Interesado/ }));
    expect(names()).toEqual(['Zoila Peña', 'Ana Rosario']);
    const links = screen.getAllByRole('link', { name: 'Ver venta' });
    expect(links[0]).toHaveAttribute('href', expect.stringMatching(/^\/constructora\/sales\/s-/));
  });
});
