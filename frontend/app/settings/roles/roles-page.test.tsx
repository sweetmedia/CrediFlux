import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@/lib/api/roles';
import type { User } from '@/lib/api/users';
import { NAV_GROUPS, visibleNavGroups } from '@/components/layout/nav';

const roles = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  reset: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('@/lib/api/roles', () => ({ rolesAPI: roles }));
const getTeamMembers = vi.fn();
vi.mock('@/lib/api/users', () => ({ usersAPI: { getTeamMembers: (...a: unknown[]) => getTeamMembers(...a) } }));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const sesion = vi.hoisted(() => ({
  negar: new Set<string>(),
  user: { id: 1, role: 'admin', is_tenant_owner: true, is_superuser: false } as Record<string, unknown>,
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: sesion.user, tenant: { id: 3 } }),
}));
const CATALOGO = [
  { key: 'customers', label: 'Clientes', permissions: [{ code: 'customers.view', label: 'Ver clientes' }, { code: 'customers.edit', label: 'Editar clientes' }, { code: 'customers.delete', label: 'Eliminar clientes' }] },
  { key: 'loans', label: 'Préstamos', permissions: [{ code: 'loans.view', label: 'Ver préstamos' }, { code: 'loans.approve', label: 'Aprobar préstamos' }] },
];
vi.mock('@/lib/permissions', () => ({
  useCan: () => (code: string) => !sesion.negar.has(code),
  usePermissionCatalog: () => ({ data: CATALOGO, isLoading: false }),
}));

import RolesPage from '@/app/settings/roles/page';

const rol = (key: string, name: string, permissions: string[], over: Partial<Role> = {}): Role => ({
  key,
  name,
  description: `Descripción de ${name}`,
  is_system: true,
  permissions,
  default_permissions: permissions,
  is_modified: false,
  user_count: 0,
  ...over,
});

const ROLES: Role[] = [
  rol('admin', 'Administrador', ['customers.view', 'customers.edit', 'customers.delete', 'loans.view', 'loans.approve'], { user_count: 1 }),
  rol('cashier', 'Cajero', ['customers.view', 'loans.view'], { user_count: 2 }),
  rol('collector', 'Cobrador', ['customers.view'], { user_count: 4 }),
  rol('manager', 'Gerente', ['customers.view', 'customers.edit', 'loans.view'], {
    default_permissions: ['customers.view', 'customers.edit', 'loans.view', 'loans.approve'],
    is_modified: true,
  }),
  rol('supervisor-zona', 'Supervisor de zona', ['customers.view'], { is_system: false, default_permissions: null, user_count: 2 }),
  rol('vacio', 'Sin usuarios', ['customers.view'], { is_system: false, default_permissions: null, user_count: 0 }),
];

const miembro = (id: number, nombre: string): User =>
  ({ id, email: `${nombre.toLowerCase()}@demo.do`, full_name: nombre, first_name: nombre, last_name: '', role: 'supervisor-zona' }) as unknown as User;

function montar(url = '/settings/roles') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/settings/roles', element: <RolesPage /> }], { initialEntries: [url] });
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

const toggle = (nombre: string) => screen.getByRole('checkbox', { name: new RegExp(nombre) });

beforeEach(() => {
  vi.clearAllMocks();
  sesion.negar.clear();
  sesion.user = { id: 1, role: 'admin', is_tenant_owner: true, is_superuser: false };
  movil(false);
  roles.list.mockResolvedValue(ROLES);
  getTeamMembers.mockResolvedValue({ count: 2, next: null, previous: null, results: [miembro(7, 'Esther'), miembro(8, 'Julio')], activos: 2, max_users: 10 });
});

describe('Roles y permisos', () => {
  it('muestra el encabezado, los roles con su conteo y el primer rol', async () => {
    montar();
    expect(await screen.findByRole('heading', { name: 'Roles y permisos' })).toBeInTheDocument();
    await screen.findByRole('heading', { name: 'Administrador' });
    expect(screen.getByText('Qué puede hacer cada rol del equipo.')).toBeInTheDocument();
    expect(screen.getByText('2 usuarios · sistema')).toBeInTheDocument();
    expect(screen.getByText('Roles propios')).toBeInTheDocument();
  });

  it('cambiar dos permisos muestra «2 cambios sin guardar» y Guardar manda PATCH con los permisos', async () => {
    const user = userEvent.setup();
    roles.update.mockResolvedValue({ ...ROLES[1], permissions: ['customers.view', 'loans.view', 'customers.edit', 'loans.approve'] });
    montar('/settings/roles?rol=cashier');
    await screen.findByRole('heading', { name: 'Cajero' });
    await user.click(toggle('Editar clientes'));
    await user.click(toggle('Aprobar préstamos'));
    expect(screen.getByText(/2 cambios sin guardar en Cajero/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(roles.update).toHaveBeenCalledTimes(1));
    const [key, data] = roles.update.mock.calls[0];
    expect(key).toBe('cashier');
    expect([...data.permissions].sort()).toEqual(['customers.edit', 'customers.view', 'loans.approve', 'loans.view']);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('Descartar vuelve a los permisos guardados', async () => {
    const user = userEvent.setup();
    montar('/settings/roles?rol=cashier');
    await screen.findByRole('heading', { name: 'Cajero' });
    expect(toggle('Editar clientes')).not.toBeChecked();
    await user.click(toggle('Editar clientes'));
    expect(toggle('Editar clientes')).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(toggle('Editar clientes')).not.toBeChecked();
    expect(screen.queryByText(/sin guardar/)).not.toBeInTheDocument();
  });

  it('un 403 de anti-escalada muestra el texto del servidor', async () => {
    const user = userEvent.setup();
    roles.update.mockRejectedValue({ response: { status: 403, data: { detail: 'No puedes dar un permiso que no tienes.', required_permission: 'loans.approve' } } });
    montar('/settings/roles?rol=cashier');
    await screen.findByRole('heading', { name: 'Cajero' });
    await user.click(toggle('Aprobar préstamos'));
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No puedes dar un permiso que no tienes.'));
  });

  it('admin: aviso y toggles deshabilitados', async () => {
    montar();
    await screen.findByRole('heading', { name: 'Administrador' });
    expect(screen.getByText('Este rol tiene todos los permisos y no se puede modificar.')).toBeInTheDocument();
    for (const c of screen.getAllByRole('checkbox')) expect(c).toBeDisabled();
  });

  it('rol del sistema modificado: banner con el conteo y Restablecer llama reset tras confirmar', async () => {
    const user = userEvent.setup();
    roles.reset.mockResolvedValue(ROLES[3]);
    montar('/settings/roles?rol=manager');
    await screen.findByRole('heading', { name: 'Gerente' });
    expect(screen.getByText('Rol del sistema modificado: 1 permiso distinto al de fábrica.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restablecer permisos de fábrica' }));
    const dialogo = await screen.findByRole('alertdialog');
    await user.click(within(dialogo).getByRole('button', { name: /Restablecer/ }));
    await waitFor(() => expect(roles.reset).toHaveBeenCalledWith('manager'));
  });

  it('eliminar un rol con usuarios pide «Pasarlos a» y reasigna', async () => {
    const user = userEvent.setup();
    roles.remove.mockResolvedValue(undefined);
    montar('/settings/roles?rol=supervisor-zona');
    await screen.findByRole('heading', { name: 'Supervisor de zona' });
    await user.click(screen.getByRole('button', { name: 'Eliminar' }));
    const dialogo = await screen.findByRole('dialog');
    expect(await within(dialogo).findByText('Esther')).toBeInTheDocument();
    expect(getTeamMembers).toHaveBeenCalledWith(expect.objectContaining({ role: 'supervisor-zona' }));
    const destino = within(dialogo).getByLabelText('Pasarlos a');
    const opciones = within(destino).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    expect(opciones).not.toContain('admin');
    expect(opciones).not.toContain('supervisor-zona');
    await user.selectOptions(destino, 'collector');
    await user.click(within(dialogo).getByRole('button', { name: 'Reasignar y eliminar' }));
    await waitFor(() => expect(roles.remove).toHaveBeenCalledWith('supervisor-zona', 'collector'));
  });

  it('eliminar un rol sin usuarios sólo pide confirmación', async () => {
    const user = userEvent.setup();
    roles.remove.mockResolvedValue(undefined);
    montar('/settings/roles?rol=vacio');
    await screen.findByRole('heading', { name: 'Sin usuarios' });
    await user.click(screen.getByRole('button', { name: 'Eliminar' }));
    const dialogo = await screen.findByRole('alertdialog');
    await user.click(within(dialogo).getByRole('button', { name: 'Eliminar rol' }));
    await waitFor(() => expect(roles.remove).toHaveBeenCalledWith('vacio'));
  });

  it('quien no es dueño ve su propio rol en sólo lectura, con la nota', async () => {
    sesion.user = { id: 5, role: 'manager', is_tenant_owner: false, is_superuser: false };
    montar('/settings/roles?rol=manager');
    expect(await screen.findByText('No puedes editar tu propio rol.')).toBeInTheDocument();
    for (const c of screen.getAllByRole('checkbox')) expect(c).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Restablecer permisos de fábrica' })).not.toBeInTheDocument();
  });

  it('quien no es dueño no ve Eliminar ni Renombrar en su propio rol propio', async () => {
    sesion.user = { id: 5, role: 'supervisor-zona', is_tenant_owner: false, is_superuser: false };
    montar('/settings/roles?rol=supervisor-zona');
    expect(await screen.findByText('No puedes editar tu propio rol.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Renombrar' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Duplicar' })).toBeInTheDocument();
  });

  it('el dueño sí edita el rol que tiene', async () => {
    sesion.user = { id: 1, role: 'manager', is_tenant_owner: true, is_superuser: false };
    montar('/settings/roles?rol=manager');
    expect(await screen.findByRole('button', { name: 'Restablecer permisos de fábrica' })).toBeInTheDocument();
    expect(screen.queryByText('No puedes editar tu propio rol.')).not.toBeInTheDocument();
  });

  it('?rol=cashier selecciona ese rol', async () => {
    montar('/settings/roles?rol=cashier');
    expect(await screen.findByRole('heading', { name: 'Cajero' })).toBeInTheDocument();
  });

  it('Nuevo rol: nombre, «Partir de» con el conteo y crea con los permisos del otro rol', async () => {
    const user = userEvent.setup();
    const creado = rol('cajero-de-sucursal', 'Cajero de sucursal', ['customers.view', 'loans.view'], { is_system: false, default_permissions: null });
    roles.create.mockImplementation(async () => {
      roles.list.mockResolvedValue([...ROLES, creado]);
      return creado;
    });
    montar();
    await screen.findByRole('heading', { name: 'Administrador' });
    await user.click(screen.getByRole('button', { name: 'Nuevo rol' }));
    const dialogo = await screen.findByRole('dialog');
    await user.type(within(dialogo).getByLabelText(/Nombre/), 'Cajero de sucursal');
    await user.selectOptions(within(dialogo).getByLabelText('Partir de'), 'cashier');
    expect(within(dialogo).getByText(/Se copian los 2 permisos/)).toBeInTheDocument();
    await user.click(within(dialogo).getByRole('button', { name: 'Crear rol' }));
    await waitFor(() => expect(roles.create).toHaveBeenCalledWith({ name: 'Cajero de sucursal', description: '', permissions: ['customers.view', 'loans.view'] }));
    expect(await screen.findByRole('heading', { name: 'Cajero de sucursal' })).toBeInTheDocument();
  });

  it('Duplicar abre Nuevo rol con «Partir de» fijado', async () => {
    const user = userEvent.setup();
    montar('/settings/roles?rol=supervisor-zona');
    await screen.findByRole('heading', { name: 'Supervisor de zona' });
    await user.click(screen.getByRole('button', { name: 'Duplicar' }));
    const dialogo = await screen.findByRole('dialog');
    const base = within(dialogo).getByLabelText('Partir de') as HTMLSelectElement;
    expect(base.value).toBe('supervisor-zona');
    expect(base).toBeDisabled();
  });

  it('sin team.assign_roles todo es de sólo lectura', async () => {
    sesion.negar.add('team.assign_roles');
    montar('/settings/roles?rol=cashier');
    await screen.findByRole('heading', { name: 'Cajero' });
    for (const c of screen.getAllByRole('checkbox')) expect(c).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Nuevo rol' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Duplicar' })).not.toBeInTheDocument();
  });

  it('en móvil los roles van como chips', async () => {
    movil(true);
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Administrador' });
    await user.click(screen.getByRole('tab', { name: /Cajero/ }));
    expect(await screen.findByRole('heading', { name: 'Cajero' })).toBeInTheDocument();
  });

  it('el menú tiene «Roles y permisos» para team.view, después de Equipo', () => {
    const grupo = visibleNavGroups(NAV_GROUPS, (c) => c === 'team.view').find((g) => g.id === 'admin');
    const hrefs = grupo?.items.map((i) => i.href) ?? [];
    expect(grupo?.items.find((i) => i.href === '/settings/roles')?.label).toBe('Roles y permisos');
    expect(hrefs.indexOf('/settings/roles')).toBe(hrefs.indexOf('/users') + 1);
  });
});
