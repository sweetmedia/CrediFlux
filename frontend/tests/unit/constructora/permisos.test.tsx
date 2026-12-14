import { screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { NAV_GROUPS, visibleNavGroups } from '@/components/layout/nav';

/**
 * Tabla rol × página con los permisos REALES de los roles de sistema del backend
 * (`backend/apps/users/permissions_catalog.py`: `SYSTEM_ROLES` + `_ROLES_POR_CODIGO`; los códigos de
 * Constructora también están en la migración `users/0012` y `0013`). Si un rol cambia allá, esta
 * tabla se actualiza a mano: es la que dice qué ve cada persona.
 */
const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/download', () => ({
  openPdf: vi.fn(), downloadPdf: vi.fn(), downloadFile: vi.fn(), openFile: vi.fn(),
}));
// Toda llamada a la API queda pendiente: la página muestra su marco (o el aviso de permiso) y nada más.
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: new Proxy({}, {
    get: (_t, name: string) => (name.endsWith('Url') ? () => '/x' : () => new Promise(() => {})),
  }),
}));

import ProjectsPage from '@/app/constructora/projects/page';
import NewProjectPage from '@/app/constructora/projects/new/page';
import ProjectDetailPage from '@/app/constructora/projects/[id]/page';
import EditProjectPage from '@/app/constructora/projects/[id]/edit/page';
import SalesPage from '@/app/constructora/sales/page';
import NewSalePage from '@/app/constructora/sales/new/page';
import SaleDetailPage from '@/app/constructora/sales/[id]/page';
import PaymentPage from '@/app/constructora/sales/[id]/payment/page';
import ReplanPage from '@/app/constructora/sales/[id]/replan/page';
import LeadsPage from '@/app/constructora/leads/page';
import CommissionsPage from '@/app/constructora/commissions/page';
import SettingsConstructoraPage from '@/app/settings/constructora/page';

const CAJA = ['cashbox.view', 'cashbox.open', 'cashbox.close', 'cashbox.movements'];
const GERENTE = [
  'constructora.projects.view', 'constructora.projects.manage', 'constructora.sales.view', 'constructora.sales.create',
  'constructora.sales.edit_plan', 'constructora.sales.cancel', 'constructora.payments.create',
  'constructora.payments.confirm_deposit', 'constructora.payments.void', 'constructora.rate.override',
  'constructora.leads.view', 'constructora.leads.manage', 'constructora.commissions.view',
];

type Rol = 'dueño' | 'admin' | 'gerente' | 'cajero' | 'sin permisos';

const ROLES: Record<Rol, { owner: boolean; permissions: string[] }> = {
  // El dueño del tenant puede todo aunque su lista de permisos venga vacía (respaldo de `useCan`).
  dueño: { owner: true, permissions: [] },
  // Administrador = ALL_CODES (cashbox.registers incluido).
  admin: {
    owner: false,
    permissions: [...CAJA, 'cashbox.registers', ...GERENTE, 'constructora.settings', 'constructora.commissions.manage'],
  },
  // Gerente: todo Constructora salvo configuración y pagar comisiones.
  gerente: { owner: false, permissions: [...CAJA, ...GERENTE] },
  // Cajero: sólo proyectos y ventas en lectura, y registrar pagos. NO ve prospectos ni comisiones ni configuración.
  cajero: {
    owner: false,
    permissions: [...CAJA, 'constructora.projects.view', 'constructora.sales.view', 'constructora.payments.create'],
  },
  // «Sin permisos» = rol de sólo lectura (viewer): ningún código de Constructora.
  'sin permisos': { owner: false, permissions: ['cashbox.view'] },
};

const ORDEN: Rol[] = ['dueño', 'admin', 'gerente', 'cajero', 'sin permisos'];

interface Pagina {
  nombre: string;
  ruta: string;
  patron: string;
  Page: () => React.ReactElement | null;
  /** Quién la ve, en el orden de ORDEN. */
  ve: [boolean, boolean, boolean, boolean, boolean];
}

const PAGINAS: Pagina[] = [
  { nombre: 'proyectos', ruta: '/constructora/projects', patron: '/constructora/projects', Page: ProjectsPage, ve: [true, true, true, true, false] },
  { nombre: 'nuevo proyecto', ruta: '/constructora/projects/new', patron: '/constructora/projects/new', Page: NewProjectPage, ve: [true, true, true, false, false] },
  { nombre: 'detalle de proyecto', ruta: '/constructora/projects/p1', patron: '/constructora/projects/:id', Page: ProjectDetailPage, ve: [true, true, true, true, false] },
  { nombre: 'editar proyecto', ruta: '/constructora/projects/p1/edit', patron: '/constructora/projects/:id/edit', Page: EditProjectPage, ve: [true, true, true, false, false] },
  { nombre: 'ventas', ruta: '/constructora/sales', patron: '/constructora/sales', Page: SalesPage, ve: [true, true, true, true, false] },
  { nombre: 'nueva venta', ruta: '/constructora/sales/new', patron: '/constructora/sales/new', Page: NewSalePage, ve: [true, true, true, false, false] },
  { nombre: 'detalle de venta', ruta: '/constructora/sales/s1', patron: '/constructora/sales/:id', Page: SaleDetailPage, ve: [true, true, true, true, false] },
  { nombre: 'registrar pago', ruta: '/constructora/sales/s1/payment', patron: '/constructora/sales/:id/payment', Page: PaymentPage, ve: [true, true, true, true, false] },
  { nombre: 'reacomodar plan', ruta: '/constructora/sales/s1/replan', patron: '/constructora/sales/:id/replan', Page: ReplanPage, ve: [true, true, true, false, false] },
  { nombre: 'prospectos', ruta: '/constructora/leads', patron: '/constructora/leads', Page: LeadsPage, ve: [true, true, true, false, false] },
  { nombre: 'comisiones', ruta: '/constructora/commissions', patron: '/constructora/commissions', Page: CommissionsPage, ve: [true, true, true, false, false] },
  { nombre: 'configuración de Constructora', ruta: '/settings/constructora', patron: '/settings/constructora', Page: SettingsConstructoraPage, ve: [true, true, false, false, false] },
];

const SIN_PERMISO = 'No tienes permiso para ver esta sección.';

function montar(p: Pagina, rol: Rol, modules?: string[]) {
  const { owner, permissions } = ROLES[rol];
  auth.current = authValue({ owner, permissions, ...(modules ? { modules } : {}) });
  const Page = p.Page;
  return renderWithQuery(
    <MemoryRouter initialEntries={[p.ruta]}>
      <Routes><Route path={p.patron} element={<Page />} /></Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => vi.clearAllMocks());

describe('permisos de Constructora: rol × página', () => {
  const casos = PAGINAS.flatMap((p) => ORDEN.map((rol, i) => ({ p, rol, ve: p.ve[i] })));

  it.each(casos)('$p.nombre · $rol → ve: $ve', ({ p, rol, ve }) => {
    montar(p, rol);
    if (ve) {
      expect(screen.queryByText(SIN_PERMISO)).toBeNull();
      expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    } else {
      expect(screen.getByText(SIN_PERMISO)).toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    }
  });

  it('sin el módulo en el tenant ninguna página existe, ni siquiera para el dueño', () => {
    for (const p of PAGINAS) {
      const { unmount } = montar(p, 'dueño', ['loans']);
      expect(screen.queryByText(SIN_PERMISO)).toBeNull();
      expect(screen.queryByRole('heading', { level: 1, name: /Proyectos|Ventas|Prospectos|Comisiones|Registrar pago|Reacomodar/ })).toBeNull();
      unmount();
    }
  });
});

describe('permisos de Constructora: acciones de cabecera', () => {
  const sales = PAGINAS.find((p) => p.nombre === 'ventas')!;
  const projects = PAGINAS.find((p) => p.nombre === 'proyectos')!;

  it.each([
    ['dueño', true], ['admin', true], ['gerente', true], ['cajero', false],
  ] as [Rol, boolean][])('«Nueva venta» en Ventas · %s → %s', (rol, ve) => {
    montar(sales, rol);
    expect(!!screen.queryByRole('link', { name: 'Nueva venta' })).toBe(ve);
  });

  it.each([
    ['dueño', true], ['admin', true], ['gerente', true], ['cajero', false],
  ] as [Rol, boolean][])('«Nuevo proyecto» en Proyectos · %s → %s', (rol, ve) => {
    montar(projects, rol);
    expect(!!screen.queryByRole('link', { name: 'Nuevo proyecto' })).toBe(ve);
  });
});

describe('permisos de Constructora: menú', () => {
  const items = (rol: Rol, id: string) => {
    const { owner, permissions } = ROLES[rol];
    const can = (c: string) => owner || permissions.includes(c);
    return visibleNavGroups(NAV_GROUPS, can, ['loans', 'constructora']).find((g) => g.id === id)?.items.map((i) => i.label);
  };

  it.each([
    ['dueño', ['Proyectos', 'Ventas', 'Prospectos', 'Comisiones', 'Vendedores'], ['Constructora']],
    ['admin', ['Proyectos', 'Ventas', 'Prospectos', 'Comisiones', 'Vendedores'], ['Constructora']],
    ['gerente', ['Proyectos', 'Ventas', 'Prospectos', 'Comisiones', 'Vendedores'], undefined],
    ['cajero', ['Proyectos', 'Ventas', 'Vendedores'], undefined],
    ['sin permisos', undefined, undefined],
  ] as [Rol, string[] | undefined, string[] | undefined][])('%s', (rol, grupo, ajuste) => {
    expect(items(rol, 'constructora')).toEqual(grupo);
    expect((items(rol, 'admin') ?? []).filter((l) => l === 'Constructora')).toEqual(ajuste ?? []);
  });
});
