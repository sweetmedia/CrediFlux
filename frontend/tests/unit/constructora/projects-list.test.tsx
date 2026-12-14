import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { canonSale } from './fixtures';
import type { Project, ProjectSummary } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: { listProjects: vi.fn(), projectsSummary: vi.fn(), listSales: vi.fn(), getRules: vi.fn(),
    cancelSale: vi.fn(), listPayments: vi.fn(), confirmDeposit: vi.fn(),
  },
}));

import ProjectsPage from '@/app/constructora/projects/page';
import { constructoraAPI } from '@/lib/api/constructora';

const ALL = [
  'constructora.projects.view', 'constructora.projects.manage',
  'constructora.sales.view', 'constructora.sales.create', 'constructora.sales.cancel', 'constructora.payments.confirm_deposit',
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
    commission_value: null, commission_earned_on: '', notify_buyer: true, photos: [],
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
    const totales = screen.getByRole('region', { name: 'Totales de los proyectos en venta' });
    const rows = within(totales).getAllByRole('row', { name: /Total en / });
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('US$ 5,689,274.00')).toBeInTheDocument();
    expect(within(rows[1]).getByText('RD$ 1,000.00')).toBeInTheDocument();
    // Cada fila dice qué proyectos suma.
    expect(within(rows[1]).getByText('Torre Peso')).toBeInTheDocument();
    expect(within(rows[0]).queryByText(/Torre Peso/)).not.toBeInTheDocument();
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
    expect(screen.queryByText('Separadas por confirmar')).not.toBeInTheDocument();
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
    expect(within(screen.getByRole('article')).getByText('Torre Cerrada')).toBeInTheDocument();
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
    const names = () => within(screen.getByRole('region', { name: /Separadas por confirmar/ })).getAllByRole('row').slice(1).map((r) => (within(r).getAllByRole('cell')[1].querySelector('span') as HTMLElement).textContent);
    fireEvent.click(screen.getByRole('button', { name: /Interesado/ }));
    expect(names()).toEqual(['Ana Rosario', 'Zoila Peña']);
    fireEvent.click(screen.getByRole('button', { name: /Interesado/ }));
    expect(names()).toEqual(['Zoila Peña', 'Ana Rosario']);
    const links = screen.getAllByRole('link', { name: 'Ver venta' });
    expect(links[0]).toHaveAttribute('href', expect.stringMatching(/^\/constructora\/sales\/s-/));
  });
});

describe('Proyectos — borradores y separadas por confirmar', () => {
  const held = (over = {}) => canonSale({
    id: 's-h', status: 'separada', unit_number: '504', customer_name: 'Zoila Peña', number: 'VT-0001',
    reservation_date: '2026-04-01', hold_expires_on: '2026-04-15', hold_expired: false, paid_total: '1000.00', ...over,
  });
  const rules = (over = {}) => ({ hold_days: 14, cancel_requires_totp: false, ...over });

  beforeEach(() => {
    vi.mocked(constructoraAPI.getRules).mockResolvedValue(rules() as never);
  });

  it('la pestaña «Borradores» lista los proyectos planificados', async () => {
    mockData([project(), project({ id: 'p2', name: 'Torre Borrador', code: 'BOR', status: 'planificado' })], [summary()]);
    show();
    await screen.findByRole('article');
    expect(screen.queryByRole('tab', { name: /Planificados/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Borradores/ }));
    expect(screen.getByText('Torre Borrador')).toBeInTheDocument();
    expect(screen.queryByText('Residencial Gabriel III')).not.toBeInTheDocument();
  });

  it('«Vence» sale sólo si el bloqueo vence; el vencido se marca y no se libera solo', async () => {
    mockData([project()], [summary()], [held(), held({ id: 's-e', customer_name: 'Ana Rosario', hold_expires_on: '2026-03-20', hold_expired: true })]);
    show();
    await screen.findByText('Zoila Peña');
    expect(screen.getByRole('heading', { name: /Separadas por confirmar/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Vence/ })).toBeInTheDocument();
    expect(screen.getByText('15 abr')).toBeInTheDocument();
    expect(screen.getByText('20 mar')).toBeInTheDocument();
    expect(screen.getAllByText('Vencida')).toHaveLength(1);
    expect(constructoraAPI.cancelSale).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Vencidas (1)' }));
    expect(screen.queryByText('Zoila Peña')).not.toBeInTheDocument();
    expect(screen.getByText('Ana Rosario')).toBeInTheDocument();
  });

  it('sin vencimiento (hold_days 0) no hay columna «Vence»', async () => {
    mockData([project()], [summary()], [held({ hold_expires_on: null })]);
    show();
    await screen.findByText('Zoila Peña');
    expect(screen.queryByRole('columnheader', { name: /Vence/ })).not.toBeInTheDocument();
  });

  it('«Liberar» cancela la venta con «Separación liberada» (mismo endpoint que cancelar)', async () => {
    mockData([project()], [summary()], [held()]);
    vi.mocked(constructoraAPI.cancelSale).mockResolvedValue({ sale: held(), monto_cobrado: '1000.00' } as never);
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Liberar 504/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Motivo')).toHaveValue('Separación liberada');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Liberar unidad' }));
    await waitFor(() => expect(constructoraAPI.cancelSale).toHaveBeenCalledWith('s-h', 'Separación liberada', undefined));
    expect(await screen.findByText('Unidad liberada')).toBeInTheDocument();
  });

  it('con cancel_requires_totp «Liberar» pide al autorizador y su código', async () => {
    vi.mocked(constructoraAPI.getRules).mockResolvedValue(rules({ cancel_requires_totp: true }) as never);
    mockData([project()], [summary()], [held()]);
    show();
    await waitFor(() => expect(constructoraAPI.getRules).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole('button', { name: /Liberar 504/ }));
    expect(await screen.findByText(/dueño o un administrador con su código/)).toBeInTheDocument();
  });

  it('«Confirmar depósito» lista los depósitos sin confirmar y confirma el elegido', async () => {
    mockData([project()], [summary()], [held()]);
    vi.mocked(constructoraAPI.listPayments).mockResolvedValue([
      { id: 'pay-1', number: 'PG-1', amount: '1000.00', currency: 'USD', date: '2026-04-02', status: 'completado', destination: 'banco', deposit_confirmed: false },
      { id: 'pay-2', number: 'PG-2', amount: '500.00', currency: 'USD', date: '2026-04-03', status: 'completado', destination: 'banco', deposit_confirmed: true },
    ] as never);
    vi.mocked(constructoraAPI.confirmDeposit).mockResolvedValue({} as never);
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Confirmar depósito de 504/ }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/PG-1/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/PG-2/)).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar depósito' }));
    await waitFor(() => expect(constructoraAPI.confirmDeposit).toHaveBeenCalledWith('pay-1'));
  });

  it('sin permisos de cancelar ni de confirmar depósito no se dibujan los botones; sin dinero recibido tampoco el depósito', async () => {
    setAuth(['constructora.projects.view', 'constructora.sales.view']);
    mockData([project()], [summary()], [held()]);
    show();
    await screen.findByText('Zoila Peña');
    expect(screen.queryByRole('button', { name: /Liberar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Confirmar depósito/ })).not.toBeInTheDocument();
    expect(constructoraAPI.getRules).not.toHaveBeenCalled();
  });

  it('una separación sin pagos no ofrece «Confirmar depósito»', async () => {
    mockData([project()], [summary()], [held({ paid_total: '0.00' })]);
    show();
    await screen.findByText('Zoila Peña');
    expect(screen.queryByRole('button', { name: /Confirmar depósito/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Liberar 504/ })).toBeInTheDocument();
  });

  it('liberar la última vencida con «Vencidas» activo muestra las demás separaciones', async () => {
    const expired = held({ id: 's-e', customer_name: 'Ana Rosario', hold_expires_on: '2026-03-20', hold_expired: true });
    const live = held();
    vi.mocked(constructoraAPI.listSales).mockResolvedValue({ count: 2, next: null, previous: null, results: [live, expired] } as never);
    vi.mocked(constructoraAPI.projectsSummary).mockResolvedValue([summary()] as never);
    vi.mocked(constructoraAPI.listProjects).mockResolvedValue({ count: 1, next: null, previous: null, results: [project()] } as never);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Vencidas (1)' }));
    expect(screen.queryByText('Zoila Peña')).not.toBeInTheDocument();
    vi.mocked(constructoraAPI.listSales).mockResolvedValue({ count: 1, next: null, previous: null, results: [live] } as never);
    vi.mocked(constructoraAPI.cancelSale).mockResolvedValue({ sale: expired, monto_cobrado: '1000.00' } as never);
    fireEvent.click(screen.getByRole('button', { name: /Liberar 504/ }));
    // la única fila visible es la vencida (Ana Rosario, unidad 504 en el fixture): se libera
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Liberar unidad' }));
    await waitFor(() => expect(constructoraAPI.cancelSale).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole('button', { name: 'Entendido' }));
    expect(await screen.findByText('Zoila Peña')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Vencidas/ })).not.toBeInTheDocument();
  });

  it('las filas sin vencimiento quedan al final al ordenar por «Vence»', async () => {
    mockData([project()], [summary()], [
      held({ id: 's-n', customer_name: 'Sin Venc', hold_expires_on: null }),
      held({ id: 's-a', customer_name: 'Con Venc', hold_expires_on: '2026-04-20' }),
    ]);
    show();
    await screen.findByText('Con Venc');
    const names = () => within(screen.getByRole('region', { name: /Separadas por confirmar/ })).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[1].textContent);
    fireEvent.click(screen.getByRole('button', { name: /Vence/ }));
    expect(names()[0]).toMatch(/Con Venc/);
    fireEvent.click(screen.getByRole('button', { name: /Vence/ }));
    expect(names()[0]).toMatch(/Con Venc/);
  });

  it('liberar dice que cancela la venta y muestra lo recibido antes de confirmar', async () => {
    mockData([project()], [summary()], [held({ currency: 'USD', paid_total: '1500.00' })]);
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Liberar 504/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Esto cancela la venta VT-0001/)).toHaveTextContent('Ya se recibieron US$ 1,500.00: no se anulan al cancelar');
    expect(within(dialog).getByText(/Esto cancela la venta/)).toHaveTextContent('la devolución se registra aparte');
  });

  it('con las reglas caídas no se ofrece «Liberar» y se muestra el error', async () => {
    vi.mocked(constructoraAPI.getRules).mockRejectedValue({ response: { status: 500, data: { detail: 'Reglas caídas' } } });
    mockData([project()], [summary()], [held()]);
    show();
    expect(await screen.findByText(/Reglas caídas/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Liberar/ })).not.toBeInTheDocument();
  });

  it('un depósito sin pendientes lo dice y un ya_confirmado se explica', async () => {
    mockData([project()], [summary()], [held()]);
    vi.mocked(constructoraAPI.listPayments).mockResolvedValue([] as never);
    const first = show();
    fireEvent.click(await screen.findByRole('button', { name: /Confirmar depósito de 504/ }));
    expect(await screen.findByText('Esta separación no tiene depósitos por confirmar.')).toBeInTheDocument();
    first.unmount();

    vi.mocked(constructoraAPI.listPayments).mockResolvedValue([
      { id: 'pay-1', number: 'PG-1', amount: '1000.00', currency: 'USD', date: '2026-04-02', status: 'completado', destination: 'banco', deposit_confirmed: false },
    ] as never);
    vi.mocked(constructoraAPI.confirmDeposit).mockRejectedValue({ response: { status: 400, data: { code: 'ya_confirmado', detail: 'x' } } });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Confirmar depósito de 504/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Confirmar depósito' }));
    const { toast } = await import('sonner');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('El depósito ya estaba confirmado.'));
  });
});
