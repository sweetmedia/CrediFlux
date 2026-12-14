import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '@/lib/api/users';
import type { Role } from '@/lib/api/roles';

const getTeamMember = vi.fn();
const updateTeamMember = vi.fn();
const deleteTeamMember = vi.fn();
const setTeamMemberPassword = vi.fn();
vi.mock('@/lib/api/users', () => ({
  usersAPI: {
    getTeamMember: (...a: unknown[]) => getTeamMember(...a),
    updateTeamMember: (...a: unknown[]) => updateTeamMember(...a),
    deleteTeamMember: (...a: unknown[]) => deleteTeamMember(...a),
    setTeamMemberPassword: (...a: unknown[]) => setTeamMemberPassword(...a),
  },
}));
const listRoles = vi.fn();
vi.mock('@/lib/api/roles', () => ({ rolesAPI: { list: (...a: unknown[]) => listRoles(...a) } }));
const getLogs = vi.fn();
vi.mock('@/lib/api/audit', () => ({ auditAPI: { getLogs: (...a: unknown[]) => getLogs(...a) } }));
const getLoans = vi.fn();
vi.mock('@/lib/api/loans', () => ({ loansAPI: { getLoans: (...a: unknown[]) => getLoans(...a) } }));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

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
  { key: 'collections', label: 'Cobranza', permissions: [{ code: 'collections.mobile', label: 'App móvil' }] },
];
vi.mock('@/lib/permissions', () => ({
  useCan: () => (code: string) => !sesion.negar.has(code),
  usePermissionCatalog: () => ({ data: CATALOGO, isLoading: false }),
}));

import UserDetailPage from '@/app/users/[id]/page';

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
  rol('admin', 'Administrador', ['customers.view', 'customers.edit', 'loans.view', 'loans.approve', 'collections.mobile']),
  rol('collector', 'Cobrador', ['customers.view', 'loans.view', 'collections.mobile']),
  rol('viewer', 'Visor', ['customers.view', 'loans.view']),
];

const PEDRO: User = {
  id: 7,
  email: 'pedro@demo.do',
  username: 'pedro',
  first_name: 'Pedro',
  last_name: 'Núñez',
  full_name: 'Pedro Núñez',
  phone: '809-555-0101',
  role: 'viewer',
  role_name: 'Visor',
  is_2fa_enabled: true,
  job_title: 'Analista',
  department: 'Santiago',
  is_active: true,
  is_tenant_owner: false,
  is_staff: false,
  email_verified: true,
  created_at: '2026-02-03T10:00:00Z',
  updated_at: '2026-02-03T10:00:00Z',
  last_login_at: '2026-12-05T12:12:00Z',
  can_manage: true,
};

function montar(id = '7') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/users/:id', element: <UserDetailPage /> }], { initialEntries: [`/users/${id}`] });
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  sesion.user = { id: 1, role: 'admin', is_tenant_owner: false, is_superuser: false };
  sesion.negar = new Set();
  getTeamMember.mockResolvedValue(PEDRO);
  listRoles.mockResolvedValue(ROLES);
  getLogs.mockResolvedValue({
    count: 1,
    next: null,
    previous: null,
    results: [
      {
        id: 'a1',
        user: 1,
        user_email: 'luis@demo.do',
        user_name: 'Luis Almonte',
        action: 'update',
        action_display: 'Actualización',
        model_name: 'User',
        object_id: '7',
        object_repr: 'Pedro Núñez',
        changes: { role: { old: 'viewer', new: 'collector' } },
        ip_address: null,
        user_agent: null,
        extra_data: {},
        timestamp: '2026-02-05T15:00:00Z',
      },
    ],
  });
  getLoans.mockResolvedValue({ count: 38, next: null, previous: null, results: [] });
  updateTeamMember.mockImplementation(async (_id: string, data: Partial<User>) => ({ ...PEDRO, ...data }));
  setTeamMemberPassword.mockResolvedValue(undefined);
  deleteTeamMember.mockResolvedValue(undefined);
});

describe('/users/[id]', () => {
  it('pinta cabecera, estado y KPIs; sin préstamos asignados si el rol no es de cobrador', async () => {
    montar();
    expect(await screen.findByRole('heading', { name: 'Pedro Núñez' })).toBeInTheDocument();
    expect(screen.getByText(/usuario desde/)).toBeInTheDocument();
    expect(screen.getByText(/Visor · pedro@demo\.do/)).toBeInTheDocument();
    expect(screen.getByText('Activo')).toBeInTheDocument();
    expect(await screen.findByText('2 de 5 permisos')).toBeInTheDocument();
    expect(screen.getByText('Verificación 2FA')).toBeInTheDocument();
    expect(screen.getByText('Activa')).toBeInTheDocument();
    expect(screen.queryByText('Préstamos asignados')).not.toBeInTheDocument();
    expect(getLoans).not.toHaveBeenCalled();
  });

  it('un cobrador muestra sus préstamos asignados con el enlace a la mora', async () => {
    getTeamMember.mockResolvedValue({ ...PEDRO, role: 'collector', role_name: 'Cobrador', is_2fa_enabled: false });
    montar();
    expect(await screen.findByText('Préstamos asignados')).toBeInTheDocument();
    expect(await screen.findByText('38')).toBeInTheDocument();
    expect(screen.getByText('Sin 2FA')).toBeInTheDocument();
    expect(getLoans).toHaveBeenCalledWith(expect.objectContaining({ collector: '7' }));
    expect(screen.getByRole('link', { name: /Ver en mora/ })).toHaveAttribute('href', '/loans/overdue?collector=7');
  });

  it('guardar el perfil manda un PATCH sólo con lo cambiado', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    const cargo = screen.getByLabelText('Cargo');
    await user.clear(cargo);
    await user.type(cargo, 'Gerente de zona');
    expect(screen.getByText(/1 cambio sin guardar/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(updateTeamMember).toHaveBeenCalledWith('7', { job_title: 'Gerente de zona' }));
    expect(toast.success).toHaveBeenCalled();
  });

  it('el correo es sólo de lectura', async () => {
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    expect(screen.getByLabelText('Correo')).toHaveAttribute('readonly');
  });

  it('cambiar el rol a Cobrador manda role y muestra Préstamos asignados', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    await user.click(screen.getByRole('tab', { name: 'Rol y permisos' }));
    expect(screen.getByText('El cambio vale desde su próxima acción, sin cerrar su sesión.')).toBeInTheDocument();
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Rol' }), 'collector');
    await user.click(screen.getByRole('button', { name: 'Guardar rol' }));
    await waitFor(() => expect(updateTeamMember).toHaveBeenCalledWith('7', { role: 'collector' }));
    expect(await screen.findByText('Préstamos asignados')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Editar el rol Cobrador/ })).toHaveAttribute('href', '/settings/roles?rol=collector');
  });

  it('la tabla de permisos es de sólo lectura y dice cuántos tiene de cada módulo', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    await user.click(screen.getByRole('tab', { name: 'Rol y permisos' }));
    const fila = (await screen.findByRole('row', { name: /Cobranza/ })) as HTMLElement;
    expect(within(fila).getByText('0 / 1')).toBeInTheDocument();
    const clientes = screen.getByRole('row', { name: /Clientes/ });
    expect(within(clientes).getByText('1 / 2')).toBeInTheDocument();
  });

  it('el enlace Editar el rol sólo sale con team.assign_roles (aunque tenga settings.edit)', async () => {
    sesion.negar = new Set(['team.assign_roles']);
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    await user.click(screen.getByRole('tab', { name: 'Rol y permisos' }));
    await screen.findByRole('row', { name: /Cobranza/ });
    expect(screen.queryByRole('link', { name: /Editar el rol/ })).not.toBeInTheDocument();
  });

  it('sin loans.view no hay KPI de préstamos asignados', async () => {
    sesion.negar = new Set(['loans.view']);
    getTeamMember.mockResolvedValue({ ...PEDRO, role: 'collector', role_name: 'Cobrador' });
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    await screen.findByText('3 de 5 permisos');
    expect(screen.queryByText('Préstamos asignados')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Ver en mora/ })).not.toBeInTheDocument();
  });

  it('sin team.assign_roles el rol no se puede cambiar', async () => {
    sesion.negar = new Set(['team.assign_roles']);
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    await user.click(screen.getByRole('tab', { name: 'Rol y permisos' }));
    expect(screen.queryByRole('combobox', { name: 'Rol' })).not.toBeInTheDocument();
  });

  it('restablecer la contraseña llama a la API, avisa y cierra el diálogo', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    await user.click(screen.getByRole('button', { name: 'Restablecer contraseña' }));
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText('Se cerrarán sus sesiones abiertas.')).toBeInTheDocument();
    const enviar = within(dialogo).getByRole('button', { name: 'Restablecer contraseña' });
    expect(enviar).toBeDisabled();
    await user.type(within(dialogo).getByLabelText('Contraseña nueva'), '12345678');
    expect(enviar).toBeDisabled(); // sólo números
    await user.clear(within(dialogo).getByLabelText('Contraseña nueva'));
    await user.type(within(dialogo).getByLabelText('Contraseña nueva'), 'Clave-Temporal-91');
    await user.click(enviar);
    await waitFor(() => expect(setTeamMemberPassword).toHaveBeenCalledWith(7, 'Clave-Temporal-91'));
    expect(toast.success).toHaveBeenCalledWith('Contraseña restablecida. Sus sesiones se cerraron.');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('un error del servidor al restablecer queda en el diálogo', async () => {
    setTeamMemberPassword.mockRejectedValue({ response: { data: { password: ['Esta contraseña es demasiado común.'] } } });
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    await user.click(screen.getByRole('button', { name: 'Restablecer contraseña' }));
    const dialogo = await screen.findByRole('dialog');
    await user.type(within(dialogo).getByLabelText('Contraseña nueva'), 'password1');
    await user.click(within(dialogo).getByRole('button', { name: 'Restablecer contraseña' }));
    expect(await within(dialogo).findByText(/demasiado común/)).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('desactivar pide confirmación y llama a deleteTeamMember', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    await user.click(screen.getByRole('button', { name: 'Desactivar' }));
    await user.click(await screen.findByRole('button', { name: 'Desactivar usuario' }));
    await waitFor(() => expect(deleteTeamMember).toHaveBeenCalledWith('7'));
  });

  it('un usuario desactivado se activa con PATCH is_active', async () => {
    getTeamMember.mockResolvedValue({ ...PEDRO, is_active: false });
    const user = userEvent.setup();
    montar();
    expect(await screen.findByText('Desactivado')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Activar' }));
    await user.click(await screen.findByRole('button', { name: 'Activar usuario' }));
    await waitFor(() => expect(updateTeamMember).toHaveBeenCalledWith('7', { is_active: true }));
  });

  it('sin team.delete no hay Desactivar y sin team.edit no hay Restablecer', async () => {
    sesion.negar = new Set(['team.delete', 'team.edit']);
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    expect(screen.queryByRole('button', { name: 'Desactivar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restablecer contraseña' })).not.toBeInTheDocument();
  });

  it('sobre uno mismo no hay Desactivar ni Restablecer', async () => {
    sesion.user = { id: 7, role: 'admin', is_tenant_owner: false };
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    expect(screen.queryByRole('button', { name: 'Desactivar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restablecer contraseña' })).not.toBeInTheDocument();
  });

  it('sobre el dueño no hay acciones salvo que el actor sea el dueño', async () => {
    getTeamMember.mockResolvedValue({ ...PEDRO, is_tenant_owner: true, role: 'admin', role_name: 'Dueño', can_manage: false });
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    expect(screen.queryByRole('button', { name: 'Desactivar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restablecer contraseña' })).not.toBeInTheDocument();
  });

  it('sin can_manage (el servidor lo negaría) no hay acciones, el perfil es de lectura y el rol no se cambia', async () => {
    getTeamMember.mockResolvedValue({ ...PEDRO, can_manage: false });
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    expect(screen.queryByRole('button', { name: 'Desactivar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restablecer contraseña' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Nombre')).toHaveAttribute('readonly');
    await user.click(screen.getByRole('tab', { name: 'Rol y permisos' }));
    expect(screen.queryByRole('combobox', { name: 'Rol' })).not.toBeInTheDocument();
  });

  it('el superusuario puede restablecer al dueño si el servidor lo permite (sin Desactivar)', async () => {
    sesion.user = { id: 1, role: 'viewer', is_tenant_owner: false, is_superuser: true };
    getTeamMember.mockResolvedValue({ ...PEDRO, is_tenant_owner: true, role: 'admin', role_name: 'Dueño', can_manage: true });
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    expect(screen.getByRole('button', { name: 'Restablecer contraseña' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Desactivar' })).not.toBeInTheDocument();
  });

  it('el cambio de rol no ofrece roles con permisos que el actor no tiene', async () => {
    sesion.negar = new Set(['collections.mobile']);
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    await user.click(screen.getByRole('tab', { name: 'Rol y permisos' }));
    const select = screen.getByRole('combobox', { name: 'Rol' });
    expect(within(select).queryByRole('option', { name: 'Cobrador' })).toBeNull();
    expect(within(select).getByRole('option', { name: 'Visor' })).toBeInTheDocument();
  });

  it('sin collections.view no hay enlace «Ver en mora»', async () => {
    sesion.negar = new Set(['collections.view']);
    getTeamMember.mockResolvedValue({ ...PEDRO, role: 'collector', role_name: 'Cobrador' });
    montar();
    expect(await screen.findByText('Préstamos asignados')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Ver en mora/ })).not.toBeInTheDocument();
  });

  it('el dueño sí puede restablecer a otro usuario', async () => {
    sesion.user = { id: 1, role: 'admin', is_tenant_owner: true };
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    expect(screen.getByRole('button', { name: 'Restablecer contraseña' })).toBeInTheDocument();
  });

  it('sin settings.audit no hay pestaña Actividad', async () => {
    sesion.negar = new Set(['settings.audit']);
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    expect(screen.queryByRole('tab', { name: /Actividad/ })).not.toBeInTheDocument();
    expect(getLogs).not.toHaveBeenCalled();
  });

  it('Actividad lista la bitácora del usuario con autor y fecha', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Pedro Núñez' });
    await user.click(screen.getByRole('tab', { name: /Actividad/ }));
    expect(await screen.findByText(/Luis Almonte/)).toBeInTheDocument();
    expect(await screen.findByText(/Rol: Visor → Cobrador/)).toBeInTheDocument();
    expect(getLogs).toHaveBeenCalledWith(expect.objectContaining({ model_name: 'User', object_id: '7' }));
  });

  it('un usuario inexistente muestra el error con Reintentar', async () => {
    getTeamMember.mockRejectedValue({ response: { status: 404, data: { error: 'Usuario no encontrado.' } } });
    montar('99');
    expect(await screen.findByText('Usuario no encontrado.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reintentar/ })).toBeInTheDocument();
  });
});
