import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@/lib/api/roles';

const getTeamMembers = vi.fn();
const createTeamMember = vi.fn();
vi.mock('@/lib/api/users', () => ({
  usersAPI: {
    getTeamMembers: (...a: unknown[]) => getTeamMembers(...a),
    createTeamMember: (...a: unknown[]) => createTeamMember(...a),
  },
}));
const listRoles = vi.fn();
vi.mock('@/lib/api/roles', () => ({ rolesAPI: { list: (...a: unknown[]) => listRoles(...a) } }));
const toastSuccess = vi.fn();
vi.mock('sonner', () => ({ toast: { success: (...a: unknown[]) => toastSuccess(...a), error: vi.fn() } }));

const sesion = vi.hoisted(() => ({
  user: { id: 1, role: 'admin', is_tenant_owner: false, is_superuser: false } as Record<string, unknown>,
  negar: new Set<string>(),
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: sesion.user, tenant: { id: 3 } }),
}));

const CATALOGO = [
  { key: 'customers', label: 'Clientes', permissions: [{ code: 'customers.view', label: 'Ver' }, { code: 'customers.edit', label: 'Editar' }] },
  { key: 'loans', label: 'Préstamos', permissions: [{ code: 'loans.view', label: 'Ver' }, { code: 'loans.approve', label: 'Aprobar' }] },
  { key: 'cashbox', label: 'Caja', permissions: [{ code: 'cashbox.view', label: 'Ver' }] },
];
vi.mock('@/lib/permissions', () => ({
  useCan: () => (code: string) => !sesion.negar.has(code),
  usePermissionCatalog: () => ({ data: CATALOGO, isLoading: false }),
}));

import NewUserPage from '@/app/users/new/page';

const rol = (key: string, name: string, permissions: string[], over: Partial<Role> = {}): Role => ({
  key,
  name,
  description: '',
  is_system: true,
  permissions,
  default_permissions: [],
  is_modified: false,
  user_count: 2,
  ...over,
});

const ROLES: Role[] = [
  rol('admin', 'Administrador', ['customers.view', 'customers.edit', 'loans.view', 'loans.approve', 'cashbox.view']),
  rol('collector', 'Cobrador', ['customers.view', 'customers.edit', 'loans.view'], { user_count: 4 }),
  rol('zona', 'Supervisor de Zona', ['loans.view'], { is_system: false, default_permissions: null, user_count: 1 }),
];

function montar(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const router = createMemoryRouter(
    [
      { path: '/users/new', element: <NewUserPage /> },
      { path: '/users/:id', element: <p>detalle del usuario</p> },
    ],
    { initialEntries: ['/users/new'] },
  );
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

async function llenar(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/^Nombre/), 'Ramón');
  await user.type(screen.getByLabelText(/^Apellido/), 'Peña');
  await user.type(screen.getByLabelText(/^Correo/), 'ramon@demo.do');
  await user.type(screen.getByLabelText(/^Contraseña/, { selector: 'input' }), 'Ruta-Norte-26');
  await user.type(screen.getByLabelText(/^Repite la contraseña/), 'Ruta-Norte-26');
}

beforeEach(() => {
  vi.clearAllMocks();
  sesion.user = { id: 1, role: 'admin', is_tenant_owner: false, is_superuser: false };
  sesion.negar = new Set();
  listRoles.mockResolvedValue(ROLES);
  getTeamMembers.mockResolvedValue({ count: 14, next: null, previous: null, results: [], activos: 14, max_users: 20 });
  createTeamMember.mockResolvedValue({ id: 77 });
});

describe('/users/new', () => {
  it('muestra Cobrador y un rol propio, y envía la key del rol elegido', async () => {
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole('radio', { name: /Supervisor de Zona/ }));
    expect(screen.getByRole('radio', { name: /Cobrador/ })).toBeInTheDocument();
    expect(screen.getByText(/1 usuarios? · propio/)).toBeInTheDocument();
    await llenar(user);
    await user.click(screen.getAllByRole('button', { name: 'Crear usuario' }).at(-1)!);
    await waitFor(() => expect(createTeamMember).toHaveBeenCalled());
    expect(createTeamMember.mock.calls[0][0]).toMatchObject({ email: 'ramon@demo.do', first_name: 'Ramón', role: 'zona' });
    expect(createTeamMember.mock.calls[0][0]).not.toHaveProperty('confirm_password');
  });

  it('el rol admin sólo se ofrece al dueño o al superusuario', async () => {
    montar();
    await screen.findByRole('radio', { name: /Cobrador/ });
    expect(screen.queryByRole('radio', { name: /Administrador/ })).toBeNull();
  });

  it('el dueño ve el rol admin', async () => {
    sesion.user = { id: 1, role: 'admin', is_tenant_owner: true };
    montar();
    expect(await screen.findByRole('radio', { name: /Administrador/ })).toBeInTheDocument();
  });

  it('el panel cuenta los permisos del rol elegido sobre el catálogo', async () => {
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole('radio', { name: /Cobrador/ }));
    const panel = screen.getByRole('region', { name: /Lo que puede hacer un Cobrador/ });
    expect(within(panel).getByText('3 de 5 permisos')).toBeInTheDocument();
    const fila = (modulo: string) => within(panel).getByText(modulo).parentElement!;
    expect(fila('Clientes')).toHaveTextContent('Todo');
    expect(fila('Préstamos')).toHaveTextContent('Ver');
    expect(fila('Préstamos')).not.toHaveTextContent('Aprobar');
    expect(fila('Caja')).toHaveTextContent('—');
  });

  it('sin team.assign_roles no hay sección de rol y no se envía role', async () => {
    sesion.negar = new Set(['team.assign_roles']);
    const user = userEvent.setup();
    montar();
    await screen.findByLabelText(/^Nombre/);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText('Rol', { selector: 'h2' })).toBeNull();
    await llenar(user);
    await user.click(screen.getAllByRole('button', { name: 'Crear usuario' }).at(-1)!);
    await waitFor(() => expect(createTeamMember).toHaveBeenCalled());
    expect(createTeamMember.mock.calls[0][0]).not.toHaveProperty('role');
  });

  it('pinta el error 400 del correo en su campo', async () => {
    createTeamMember.mockRejectedValue({ response: { status: 400, data: { email: ['Ya existe un usuario con este correo.'] } } });
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole('radio', { name: /Cobrador/ }));
    await llenar(user);
    await user.click(screen.getAllByRole('button', { name: 'Crear usuario' }).at(-1)!);
    const campo = screen.getByLabelText(/^Correo/);
    await waitFor(() => expect(campo).toHaveAccessibleDescription(/Ya existe un usuario con este correo\./));
    expect(campo).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('detalle del usuario')).toBeNull();
  });

  it('al crear avisa y navega al detalle', async () => {
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole('radio', { name: /Cobrador/ }));
    await llenar(user);
    await user.click(screen.getAllByRole('button', { name: 'Crear usuario' }).at(-1)!);
    expect(await screen.findByText('detalle del usuario')).toBeInTheDocument();
    expect(toastSuccess).toHaveBeenCalledWith('Usuario creado.');
  });

  it('al crear invalida el equipo y los roles antes de navegar', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidar = vi.spyOn(qc, 'invalidateQueries');
    const user = userEvent.setup();
    montar(qc);
    await user.click(await screen.findByRole('radio', { name: /Cobrador/ }));
    await llenar(user);
    await user.click(screen.getAllByRole('button', { name: 'Crear usuario' }).at(-1)!);
    expect(await screen.findByText('detalle del usuario')).toBeInTheDocument();
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ['team'] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ['roles'] });
  });

  it('no ofrece roles con permisos que quien crea no tiene', async () => {
    sesion.negar = new Set(['customers.edit']);
    montar();
    expect(await screen.findByRole('radio', { name: /Supervisor de Zona/ })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Cobrador/ })).toBeNull();
  });

  it('el dueño ve todos los roles aunque su sesión no liste algún código', async () => {
    sesion.user = { id: 1, role: 'admin', is_tenant_owner: true };
    sesion.negar = new Set(['customers.edit']);
    montar();
    expect(await screen.findByRole('radio', { name: /Cobrador/ })).toBeInTheDocument();
  });

  it('el usuario es opcional: sin él no se envía username', async () => {
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole('radio', { name: /Cobrador/ }));
    expect(screen.getByLabelText(/^Usuario/)).toHaveAccessibleDescription(/se usa el correo/);
    await llenar(user);
    await user.click(screen.getAllByRole('button', { name: 'Crear usuario' }).at(-1)!);
    await waitFor(() => expect(createTeamMember).toHaveBeenCalled());
    expect(createTeamMember.mock.calls[0][0]).not.toHaveProperty('username');
  });

  it('valida la contraseña (8 caracteres, no sólo números, y que coincidan) sin llamar al servidor', async () => {
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole('radio', { name: /Cobrador/ }));
    await user.type(screen.getByLabelText(/^Nombre/), 'Ramón');
    await user.type(screen.getByLabelText(/^Apellido/), 'Peña');
    await user.type(screen.getByLabelText(/^Correo/), 'ramon@demo.do');
    await user.type(screen.getByLabelText(/^Contraseña/, { selector: 'input' }), '12345678');
    await user.type(screen.getByLabelText(/^Repite la contraseña/), '1234');
    await user.click(screen.getAllByRole('button', { name: 'Crear usuario' }).at(-1)!);
    expect(await screen.findByText('Las contraseñas no coinciden.')).toBeInTheDocument();
    expect(createTeamMember).not.toHaveBeenCalled();
  });

  it('el resumen muestra iniciales, cupo y el aviso de contraseña', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByRole('radio', { name: /Cobrador/ });
    await user.type(screen.getByLabelText(/^Nombre/), 'Ramón');
    await user.type(screen.getByLabelText(/^Apellido/), 'Peña');
    const rail = screen.getByRole('complementary', { name: 'Resumen' });
    expect(within(rail).getByText('RP')).toBeInTheDocument();
    await waitFor(() => expect(within(rail).getByText('14 → 15')).toBeInTheDocument());
    expect(within(rail).getByText('de 20')).toBeInTheDocument();
    expect(screen.getByText('No la mandes por WhatsApp junto con el correo.')).toBeInTheDocument();
  });
});
