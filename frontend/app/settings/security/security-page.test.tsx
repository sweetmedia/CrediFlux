import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  changePassword: vi.fn(),
  get2FAStatus: vi.fn(),
  disable2FA: vi.fn(),
  regenerateBackupCodes: vi.fn(),
  setup2FA: vi.fn(),
  verify2FA: vi.fn(),
}));
vi.mock('@/lib/api/auth', () => ({ authAPI: api }));

const users = vi.hoisted(() => ({ getTeamMembers: vi.fn() }));
vi.mock('@/lib/api/users', () => ({ usersAPI: users }));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const sesion = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  tenant: null as Record<string, unknown> | null,
  refreshUser: vi.fn(),
  logout: vi.fn(),
  negar: new Set<string>(),
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ user: sesion.user, tenant: sesion.tenant, isAuthenticated: true, isLoading: false, refreshUser: sesion.refreshUser, logout: sesion.logout }),
}));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !sesion.negar.has(code) }));

import SecurityPage from '@/app/settings/security/page';

const USUARIO = { id: 7, email: 'ana@demo.do', first_name: 'Ana', last_name: 'Pérez', full_name: 'Ana Pérez', is_2fa_enabled: false };

function miembro(id: number, nombre: string, con2fa: boolean) {
  return { id, full_name: nombre, first_name: nombre, last_name: '', email: `${id}@demo.do`, role: 'admin', role_name: 'Administrador', is_2fa_enabled: con2fa, is_active: true };
}

const EQUIPO = [
  ...Array.from({ length: 12 }, (_, i) => miembro(i + 1, `Con dos pasos ${i + 1}`, true)),
  miembro(20, 'Luis Gómez', false),
  miembro(21, 'Marta Díaz', false),
];

function montar() {
  const router = createMemoryRouter([{ path: '/settings/security', element: <SecurityPage /> }], { initialEntries: ['/settings/security'] });
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  sesion.user = { ...USUARIO };
  sesion.tenant = { id: 1, name: 'demo', require_2fa: true };
  sesion.negar.clear();
  api.get2FAStatus.mockResolvedValue({ is_2fa_enabled: true, backup_codes_remaining: 8 });
  api.changePassword.mockResolvedValue({});
  users.getTeamMembers.mockResolvedValue({ count: 14, next: null, previous: null, results: EQUIPO, activos: 14, max_users: 20 });
});

describe('Seguridad · contraseña', () => {
  it('muestra las reglas de F1', async () => {
    montar();
    const sec = await screen.findByRole('region', { name: 'Contraseña' });
    expect(within(sec).getByText(/8 caracteres/)).toBeInTheDocument();
    expect(within(sec).getByText('No sólo números')).toBeInTheDocument();
  });

  it('la confirmación distinta avisa sin llamar a la API', async () => {
    const user = userEvent.setup();
    montar();
    await user.type(await screen.findByLabelText('Contraseña actual'), 'vieja-clave-1');
    await user.type(screen.getByLabelText('Contraseña nueva'), 'nueva-clave-22');
    await user.type(screen.getByLabelText('Confirmar la contraseña nueva'), 'nueva-clave-23');
    await user.click(screen.getByRole('button', { name: 'Cambiar contraseña' }));
    expect(screen.getByText('Las contraseñas no coinciden.')).toBeInTheDocument();
    expect(api.changePassword).not.toHaveBeenCalled();
    expect(sesion.logout).not.toHaveBeenCalled();
  });

  it('sólo números no se manda', async () => {
    const user = userEvent.setup();
    montar();
    await user.type(await screen.findByLabelText('Contraseña actual'), 'vieja-clave-1');
    await user.type(screen.getByLabelText('Contraseña nueva'), '12345678');
    await user.type(screen.getByLabelText('Confirmar la contraseña nueva'), '12345678');
    await user.click(screen.getByRole('button', { name: 'Cambiar contraseña' }));
    expect(screen.getByText('La contraseña nueva no cumple las reglas.')).toBeInTheDocument();
    expect(api.changePassword).not.toHaveBeenCalled();
  });

  it('avisa que cambiarla cierra todas las sesiones', async () => {
    montar();
    const sec = await screen.findByRole('region', { name: 'Contraseña' });
    expect(within(sec).getByText(/Al cambiarla se cierran todas tus sesiones, también esta\./)).toBeInTheDocument();
    expect(within(sec).queryByText(/siguen abiertas/)).not.toBeInTheDocument();
  });

  it('con todo bien la cambia, lo dice y cierra la sesión para volver a entrar', async () => {
    const user = userEvent.setup();
    montar();
    await user.type(await screen.findByLabelText('Contraseña actual'), 'vieja-clave-1');
    await user.type(screen.getByLabelText('Contraseña nueva'), 'nueva-clave-22');
    await user.type(screen.getByLabelText('Confirmar la contraseña nueva'), 'nueva-clave-22');
    await user.click(screen.getByRole('button', { name: 'Cambiar contraseña' }));
    expect(api.changePassword).toHaveBeenCalledWith({
      current_password: 'vieja-clave-1',
      new_password: 'nueva-clave-22',
      confirm_password: 'nueva-clave-22',
    });
    expect(toast.success).toHaveBeenCalledWith('Contraseña cambiada. Vuelve a entrar con la nueva contraseña.');
    expect(sesion.logout).toHaveBeenCalledTimes(1);
  });
});

describe('Seguridad · verificación en dos pasos', () => {
  it('sin 2FA ofrece activarla', async () => {
    montar();
    const sec = await screen.findByRole('region', { name: 'Verificación en dos pasos' });
    expect(within(sec).getByText('Desactivada')).toBeInTheDocument();
    expect(within(sec).getByRole('button', { name: 'Activar' })).toBeInTheDocument();
    expect(api.get2FAStatus).not.toHaveBeenCalled();
  });

  it('con 2FA activa muestra «Desactivar», que pide contraseña y código', async () => {
    const user = userEvent.setup();
    sesion.user = { ...USUARIO, is_2fa_enabled: true };
    api.disable2FA.mockResolvedValue({ message: 'ok' });
    montar();
    const sec = await screen.findByRole('region', { name: 'Verificación en dos pasos' });
    expect(within(sec).getByText('Activa')).toBeInTheDocument();
    expect(await within(sec).findByText('8 códigos de respaldo sin usar')).toBeInTheDocument();
    await user.click(within(sec).getByRole('button', { name: 'Desactivar' }));
    // Sin código no se llama a la API.
    await user.type(within(sec).getByLabelText('Contraseña'), 'mi-clave-1');
    await user.click(within(sec).getByRole('button', { name: 'Desactivar la verificación' }));
    expect(within(sec).getByText('Escribe la contraseña y el código de 6 dígitos.')).toBeInTheDocument();
    expect(api.disable2FA).not.toHaveBeenCalled();
    await user.type(within(sec).getByLabelText('Código de la aplicación'), '123456');
    await user.click(within(sec).getByRole('button', { name: 'Desactivar la verificación' }));
    expect(api.disable2FA).toHaveBeenCalledWith('mi-clave-1', '123456');
    expect(sesion.refreshUser).toHaveBeenCalled();
  });
});

describe('Seguridad · 2FA en el equipo', () => {
  it('con team.view cuenta quiénes la tienen y lista a quienes no', async () => {
    montar();
    const sec = await screen.findByRole('region', { name: '2FA en el equipo' });
    expect(await within(sec).findByText('12 de 14 usuarios')).toBeInTheDocument();
    expect(users.getTeamMembers).toHaveBeenCalledWith({ is_active: true, page_size: 100 });
    expect(within(sec).getByRole('link', { name: /Luis Gómez/ })).toHaveAttribute('href', '/users/20');
    expect(within(sec).getByRole('link', { name: /Marta Díaz/ })).toHaveAttribute('href', '/users/21');
    expect(within(sec).queryByText(/Con dos pasos 1\b/)).not.toBeInTheDocument();
    expect(within(sec).getByText('Obligatoria para dueño y administradores')).toBeInTheDocument();
  });

  it('dice cuando no es obligatoria en la financiera', async () => {
    sesion.tenant = { id: 1, name: 'demo', require_2fa: false };
    montar();
    const sec = await screen.findByRole('region', { name: '2FA en el equipo' });
    expect(within(sec).getByText('No obligatoria en esta financiera')).toBeInTheDocument();
  });

  it('sin team.view no sale ni se pide el equipo', async () => {
    sesion.negar.add('team.view');
    sesion.negar.add('settings.view');
    montar();
    await screen.findByRole('region', { name: 'Contraseña' });
    expect(screen.queryByRole('region', { name: '2FA en el equipo' })).not.toBeInTheDocument();
    expect(users.getTeamMembers).not.toHaveBeenCalled();
  });
});
