import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeamList, User } from '@/lib/api/users';
import type { Role } from '@/lib/api/roles';

const getTeamMembers = vi.fn();
vi.mock('@/lib/api/users', () => ({
  usersAPI: { getTeamMembers: (...a: unknown[]) => getTeamMembers(...a) },
}));
const listRoles = vi.fn();
vi.mock('@/lib/api/roles', () => ({ rolesAPI: { list: (...a: unknown[]) => listRoles(...a) } }));

const sesion = vi.hoisted(() => ({
  user: { id: 1, role: 'admin', is_tenant_owner: false } as Record<string, unknown>,
  negar: new Set<string>(),
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: sesion.user, tenant: { id: 3 } }),
}));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !sesion.negar.has(code) }));

import UsersListPage from '@/app/users/page';

const usuario = (over: Partial<User>): User => ({
  id: 1,
  email: 'ana@demo.do',
  username: 'ana',
  first_name: 'Ana',
  last_name: 'Pérez',
  full_name: 'Ana Pérez',
  role: 'admin',
  role_name: 'Administrador',
  is_2fa_enabled: true,
  is_active: true,
  is_tenant_owner: false,
  is_staff: false,
  email_verified: true,
  created_at: '2026-01-10T12:00:00Z',
  updated_at: '2026-01-10T12:00:00Z',
  last_login_at: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
  can_manage: true,
  ...over,
});

const FILAS: User[] = [
  usuario({ id: 1 }),
  usuario({ id: 2, email: 'pedro@demo.do', full_name: 'Pedro Núñez', first_name: 'Pedro', last_name: 'Núñez', role: 'collector', role_name: 'Cobrador', is_2fa_enabled: false, last_login_at: undefined }),
  usuario({ id: 3, email: 'rosa@demo.do', full_name: 'Rosa Díaz', first_name: 'Rosa', last_name: 'Díaz', role: 'analista', role_name: 'Analista de riesgo', last_login_at: new Date(Date.now() - 50 * 60000).toISOString() }),
];

const LISTA = (results: User[], over: Partial<TeamList> = {}): TeamList => ({
  count: results.length,
  next: null,
  previous: null,
  results,
  activos: 3,
  max_users: 10,
  ...over,
});

const ROLES: Role[] = [
  { key: 'admin', name: 'Administrador', description: '', is_system: true, permissions: [], default_permissions: [], is_modified: false, user_count: 1 },
  { key: 'collector', name: 'Cobrador', description: '', is_system: true, permissions: [], default_permissions: [], is_modified: false, user_count: 1 },
  { key: 'analista', name: 'Analista de riesgo', description: '', is_system: false, permissions: [], default_permissions: null, is_modified: false, user_count: 1 },
  { key: 'vacio', name: 'Sin usuarios', description: '', is_system: false, permissions: [], default_permissions: null, is_modified: false, user_count: 0 },
];

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/users', element: <UsersListPage /> },
      { path: '/users/:id', element: <p>detalle</p> },
    ],
    { initialEntries: ['/users'] },
  );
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

/** Última llamada de la tabla (la de tarjeta «Sin 2FA» lleva page_size 200). */
const ultima = () => {
  const llamadas = getTeamMembers.mock.calls.map((c) => c[0]).filter((p) => p.page_size !== 200);
  return llamadas[llamadas.length - 1];
};

beforeEach(() => {
  vi.clearAllMocks();
  sesion.user = { id: 1, role: 'admin', is_tenant_owner: false };
  sesion.negar = new Set();
  getTeamMembers.mockResolvedValue(LISTA(FILAS));
  listRoles.mockResolvedValue(ROLES);
  movil(false);
});
afterEach(() => movil(false));

describe('/users (escritorio)', () => {
  it('pinta cabecera, KPIs, roles de la financiera y la marca «tú»', async () => {
    montar();
    const tabla = await screen.findByRole('table');
    expect(await within(tabla).findByText('Pedro Núñez')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Equipo' })).toBeInTheDocument();
    expect(within(tabla).getByText('Cobrador')).toBeInTheDocument();
    expect(within(tabla).getByText('Analista de riesgo')).toBeInTheDocument();
    expect(within(tabla).getByText('tú')).toBeInTheDocument();
    expect(within(tabla).getByText('hace 2 h')).toBeInTheDocument();
    expect(within(tabla).getByText('hace 50 min')).toBeInTheDocument();
    expect(within(tabla).getByText('Nunca')).toBeInTheDocument();
    expect(within(tabla).getByText('Sin 2FA')).toBeInTheDocument();
    expect(screen.getByText('de 10')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Roles y permisos' })).toHaveAttribute('href', '/settings/roles');
    expect(screen.getByRole('link', { name: 'Nuevo usuario' })).toHaveAttribute('href', '/users/new');
    // Roles en uso: 3 de 4 con usuarios.
    await waitFor(() => expect(screen.getByText('Roles en uso').parentElement).toHaveTextContent('3'));
    // Sin 2FA: 1 de los activos.
    await waitFor(() => expect(screen.getByText('Sin 2FA', { selector: '.cf-kpi__label' }).parentElement).toHaveTextContent('1'));
  });

  it('buscar manda `search` al servidor', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('Pedro Núñez');
    await user.type(screen.getByRole('searchbox'), 'ped');
    await waitFor(() => expect(ultima().search).toBe('ped'));
    expect(ultima().is_active).toBe(true);
  });

  it('la pestaña Desactivados manda is_active=false', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('Pedro Núñez');
    await user.click(screen.getByRole('tab', { name: 'Desactivados' }));
    await waitFor(() => expect(ultima().is_active).toBe(false));
  });

  it('el select de rol manda `role`', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('Pedro Núñez');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rol' }), 'collector');
    await waitFor(() => expect(ultima().role).toBe('collector'));
  });

  it('ordenar por «Último acceso» manda ordering=-last_login_at', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('Pedro Núñez');
    await user.click(screen.getByRole('button', { name: /Último acceso/ }));
    await waitFor(() => expect(ultima().ordering).toBe('-last_login_at'));
    await user.click(screen.getByRole('button', { name: /Último acceso/ }));
    await waitFor(() => expect(ultima().ordering).toBe('last_login_at'));
  });

  it('clic en la fila abre /users/:id', async () => {
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByText('Pedro Núñez'));
    expect(await screen.findByText('detalle')).toBeInTheDocument();
  });

  it('el nombre es un enlace a /users/:id (teclado)', async () => {
    montar();
    const enlace = await screen.findByRole('link', { name: 'Pedro Núñez' });
    expect(enlace).toHaveAttribute('href', '/users/2');
  });

  it('sin team.create no hay «Nuevo usuario»', async () => {
    sesion.negar = new Set(['team.create']);
    montar();
    await screen.findByText('Pedro Núñez');
    expect(screen.queryByRole('link', { name: 'Nuevo usuario' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Roles y permisos' })).toBeInTheDocument();
  });

  it('lista vacía', async () => {
    getTeamMembers.mockResolvedValue(LISTA([], { activos: 0 }));
    montar();
    expect(await screen.findByText('No hay usuarios en esta lista.')).toBeInTheDocument();
  });

  it('error con reintento', async () => {
    getTeamMembers.mockRejectedValue(new Error('boom'));
    montar();
    expect(await screen.findByText('No se pudo cargar el equipo')).toBeInTheDocument();
  });
});

describe('/users (móvil)', () => {
  it('filas MRow con rol y «SIN 2FA»', async () => {
    movil(true);
    montar();
    expect(await screen.findByText('Pedro Núñez')).toBeInTheDocument();
    expect(screen.getByText('SIN 2FA')).toBeInTheDocument();
    expect(screen.getByText('Cobrador')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('Pedro Núñez').closest('a')).toHaveAttribute('href', '/users/2');
  });
});
