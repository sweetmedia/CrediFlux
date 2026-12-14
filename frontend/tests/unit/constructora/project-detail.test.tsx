import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { canonSale } from './fixtures';
import type { Building, Project, ProjectSummary, Unit, UnitStatus, UnitType } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    getProject: vi.fn(), projectUnits: vi.fn(), projectsSummary: vi.fn(), listBuildings: vi.fn(),
    listUnitTypes: vi.fn(), listSales: vi.fn(), bulkUnits: vi.fn(), deleteUnit: vi.fn(), getSettings: vi.fn(),
    saveUnit: vi.fn(), createBuilding: vi.fn(), updateBuilding: vi.fn(), deleteBuilding: vi.fn(),
    saveUnitType: vi.fn(), deleteUnitType: vi.fn(),
  },
}));

import ProjectDetailPage from '@/app/constructora/projects/[id]/page';
import { constructoraAPI } from '@/lib/api/constructora';
import { toast } from 'sonner';

const api = vi.mocked(constructoraAPI);

const BASE = ['constructora.projects.view', 'constructora.sales.view', 'constructora.sales.create'];
const MANAGE = [...BASE, 'constructora.projects.manage'];

const project: Project = {
  id: 'p1', name: 'Residencial Gabriel III', code: 'GAB', location: 'Santiago', photo: null,
  currency: 'USD', status: 'en_venta', delivery_date: '2029-12-30',
  default_initial_pct: '25.00', default_reservation: '1000.00', default_signing: '2000.00',
  default_installments: 40, base_price: '150000.00', price_per_floor: '2500.00', min_installment: null,
  publish_price: true, notify_channel: 'ambos', commission_enabled: false, commission_type: '',
  commission_value: null, commission_earned_on: '', notify_buyer: true, photos: [], created_at: '', updated_at: '',
};
const building: Building = { id: 'b1', project: 'p1', name: 'Ed. 1', floors: 6, created_at: '', updated_at: '' };
const type: UnitType = {
  id: 't1', project: 'p1', name: '2 hab', area_m2: '96.40', bedrooms: 2, bathrooms: '2.0',
  floor_plan: null, thumbnail: null, created_at: '', updated_at: '',
};

function unit(floor: number, pos: number, status: UnitStatus = 'disponible'): Unit {
  const number = `${floor}0${pos}`;
  return {
    id: `u${number}`, project: 'p1', building: 'b1', building_name: 'Ed. 1', floor, number,
    unit_type: 't1', unit_type_name: '2 hab', area_m2: '96.40', list_price: '155000.00', currency: 'USD',
    photo: null, floor_plan: null, effective_floor_plan: null, status, created_at: '', updated_at: '',
  };
}

function units24(overrides: Record<string, UnitStatus> = {}): Unit[] {
  const out: Unit[] = [];
  for (let f = 1; f <= 6; f += 1) for (let p = 1; p <= 4; p += 1) out.push(unit(f, p, overrides[`${f}0${p}`] ?? 'disponible'));
  return out;
}

const summary: ProjectSummary = {
  project: 'p1', currency: 'USD', units: { total: 24, disponible: 21, bloqueada: 1, vendida: 2 },
  min_available_price: '155000.00', sold_amount: '310000.00', active_sales: 2,
  receivable: '1.00', overdue_amount: '0.00', overdue_count: 0,
};

const page = (rows: unknown[]) => ({ count: rows.length, next: null, previous: null, results: rows }) as never;

function setup(permissions: string[] = MANAGE, units: Unit[] = units24({ '101': 'vendida', '102': 'bloqueada', '103': 'vendida' })) {
  auth.current = authValue({ permissions });
  api.getProject.mockResolvedValue(project as never);
  api.projectUnits.mockResolvedValue(units as never);
  api.projectsSummary.mockResolvedValue([summary] as never);
  api.listBuildings.mockResolvedValue(page([building]) as never);
  api.listUnitTypes.mockResolvedValue(page([type]) as never);
  api.listSales.mockResolvedValue(page([canonSale({ id: 'sale-42', unit: 'u101' })]) as never);
}

const show = (query = '') =>
  renderWithQuery(
    <MemoryRouter initialEntries={[`/constructora/projects/p1${query}`]}>
      <Routes>
        <Route path="/constructora/projects/:id" element={<ProjectDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Proyecto — detalle', () => {
  it('muestra la cabecera, las cifras y el mapa con las 24 unidades', async () => {
    setup();
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Residencial Gabriel III' })).toBeInTheDocument();
    const strip = await screen.findByText('Unidades', { selector: '.cf-kpi__label' });
    expect(strip).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Ed. 1 · 601 · Disponible · US$ 155,000.00' })).toBeInTheDocument();
    expect(screen.getByText('US$')).toBeInTheDocument();
    expect(screen.getByText('310,000.00')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Editar proyecto' })).toHaveAttribute('href', '/constructora/projects/p1/edit');
    expect(screen.getByRole('link', { name: 'Nueva venta' })).toHaveAttribute('href', '/constructora/sales/new?project=p1');
  });

  it('sin projects.manage no hay pestaña Inventario ni «Editar proyecto»; con ella sí', async () => {
    setup(BASE);
    const first = show();
    await screen.findByRole('button', { name: /601 ·/ });
    expect(screen.queryByRole('tab', { name: 'Inventario' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Editar proyecto' })).not.toBeInTheDocument();
    first.unmount();

    setup(MANAGE);
    show();
    expect(await screen.findByRole('tab', { name: 'Inventario' })).toBeInTheDocument();
  });

  it('sin permiso de ver el proyecto muestra el aviso y no pide datos', () => {
    setup(['constructora.sales.view']);
    show();
    expect(screen.getByText('No tienes permiso para ver esta sección.')).toBeInTheDocument();
    expect(api.getProject).not.toHaveBeenCalled();
  });

  it('el panel de una unidad vendida enlaza a su venta', async () => {
    setup();
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Ed\. 1 · 101 · Vendida/ }));
    const link = await screen.findByRole('link', { name: 'Ver venta' });
    expect(link).toHaveAttribute('href', '/constructora/sales/sale-42');
    expect(api.listSales).toHaveBeenCalledWith(expect.objectContaining({ unit: 'u101' }));
  });

  it('con ?unit=<id> (enlace desde una venta o una comisión) llega con la ficha de esa unidad abierta', async () => {
    setup();
    show('?unit=u101');
    const link = await screen.findByRole('link', { name: 'Ver venta' });
    expect(link).toHaveAttribute('href', '/constructora/sales/sale-42');
    expect(screen.queryByText(/Toca una unidad del mapa/)).toBeNull();
  });

  it('el panel de una disponible lleva a «Nueva venta» con la unidad', async () => {
    setup();
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Ed\. 1 · 601 · Disponible/ }));
    const panel = await screen.findByRole('region', { name: /Unidad Ed\. 1 · 601/ });
    expect(within(panel).getByRole('link', { name: 'Nueva venta' })).toHaveAttribute('href', '/constructora/sales/new?unit=u601');
    expect(within(panel).getByText('US$ 155,000.00')).toBeInTheDocument();
  });

  it('sin sales.view el panel de una vendida no pide ni dibuja la venta', async () => {
    setup(['constructora.projects.view']);
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Ed\. 1 · 101 · Vendida/ }));
    await screen.findByRole('region', { name: /Unidad Ed\. 1 · 101/ });
    expect(screen.queryByRole('link', { name: 'Ver venta' })).not.toBeInTheDocument();
    expect(api.listSales).not.toHaveBeenCalled();
  });

  it('«Generar unidades» manda positions y floors y muestra el resultado', async () => {
    setup();
    api.bulkUnits.mockResolvedValue({ created: 24, skipped: 0 } as never);
    show();
    fireEvent.click(await screen.findByRole('tab', { name: 'Inventario' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Generar unidades de Ed. 1' }));
    const dialog = await screen.findByRole('dialog', { name: /Generar unidades/ });
    fireEvent.change(within(dialog).getByLabelText('Hasta el piso'), { target: { value: '6' } });
    expect(within(dialog).getByText(/hasta 6 unidades/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generar' }));
    await waitFor(() =>
      expect(api.bulkUnits).toHaveBeenCalledWith('b1', { positions: [{ suffix: '01', unit_type: 't1' }], floors: [1, 2, 3, 4, 5, 6] }),
    );
    expect(await within(dialog).findByText('24 creadas, 0 omitidas')).toBeInTheDocument();
  });

  it('«Generar unidades» no deja mandar sufijos repetidos', async () => {
    setup();
    show();
    fireEvent.click(await screen.findByRole('tab', { name: 'Inventario' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Generar unidades de Ed. 1' }));
    const dialog = await screen.findByRole('dialog', { name: /Generar unidades/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar posición' }));
    const suffixes = within(dialog).getAllByLabelText(/Sufijo/);
    fireEvent.change(suffixes[1], { target: { value: '01' } });
    expect(within(dialog).getByText('Los sufijos no pueden repetirse.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Generar' })).toBeDisabled();
  });

  it('un 400 al borrar una unidad se ve en un toast', async () => {
    setup();
    api.deleteUnit.mockRejectedValue({ response: { status: 400, data: { detail: 'Sólo se puede eliminar una unidad disponible.' } } });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Ed\. 1 · 101 · Vendida/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar unidad' }));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Eliminar' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Sólo se puede eliminar una unidad disponible.'));
    expect(api.deleteUnit).toHaveBeenCalledWith('u101');
  });

  it('«Copiar link de disponibilidad» arma el link con la clave pública y el código del proyecto, y avisa', async () => {
    setup([...MANAGE, 'constructora.settings']);
    api.getSettings.mockResolvedValue({ public_key: 'KEY123' } as never);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    show();
    await screen.findByRole('heading', { name: 'Residencial Gabriel III' });
    fireEvent.click(await screen.findByRole('button', { name: 'Copiar link de disponibilidad' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/disponibilidad?key=KEY123&project=GAB`));
    expect(toast.success).toHaveBeenCalledWith('Link de disponibilidad copiado');
  });

  it('sin clave pública no copia un link muerto: avisa y lleva a crearla', async () => {
    setup([...MANAGE, 'constructora.settings']);
    api.getSettings.mockResolvedValue({ public_key: '' } as never);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    vi.mocked(toast.success).mockClear();
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Copiar link de disponibilidad' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining('Todavía no hay clave pública'),
      expect.objectContaining({ action: expect.objectContaining({ label: 'Ir a crearla' }) }),
    ));
    expect(writeText).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('sin constructora.settings no se dibuja «Copiar link de disponibilidad»', async () => {
    setup();
    show();
    await screen.findByRole('button', { name: /601 ·/ });
    expect(screen.queryByRole('button', { name: 'Copiar link de disponibilidad' })).not.toBeInTheDocument();
  });

  it('filtra el mapa por estado', async () => {
    setup();
    show();
    await screen.findByRole('button', { name: /601 ·/ });
    fireEvent.click(screen.getByRole('button', { name: /^Vendida/, pressed: false }));
    expect(screen.getAllByRole('button', { name: /· Vendida ·/ })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /601 ·/ })).not.toBeInTheDocument();
  });
});
