import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const push = vi.fn();
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

const authAPI = vi.hoisted(() => ({
  isAuthenticated: vi.fn(() => true),
  getStoredUser: vi.fn(() => ({ id: 1, email: 'dueno@demo.do' })),
  getStoredTenant: vi.fn(() => ({ id: 1, name: 'Demo' })),
  getProfile: vi.fn(),
  logout: vi.fn(async () => {}),
}));
vi.mock('@/lib/api/auth', () => ({ authAPI }));
vi.mock('@/lib/api/tenants', () => ({ tenantsAPI: { getSettings: vi.fn(async () => ({ id: 1, name: 'Demo' })) } }));

import { AuthProvider, useAuth } from './AuthContext';

function Quien() {
  const { user, isLoading } = useAuth();
  if (isLoading) return <p>cargando</p>;
  return <p>{user ? `con sesión: ${user.email}` : 'sin sesión'}</p>;
}

const errorHttp = (status?: number) =>
  Object.assign(new Error(`HTTP ${status ?? 'red'}`), { isAxiosError: true, response: status ? { status } : undefined });

describe('AuthProvider al cargar la app', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([429, 500, 503, undefined])(
    'un fallo pasajero del perfil (%s) no cierra la sesión: sigue con el usuario guardado',
    async (status) => {
      authAPI.getProfile.mockRejectedValueOnce(errorHttp(status));
      render(<AuthProvider><Quien /></AuthProvider>);
      expect(await screen.findByText('con sesión: dueno@demo.do')).toBeInTheDocument();
      expect(authAPI.logout).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalledWith('/login');
    },
  );

  it.each([401, 403])('el perfil rechazado (%s) cierra la sesión', async (status) => {
    authAPI.getProfile.mockRejectedValueOnce(errorHttp(status));
    render(<AuthProvider><Quien /></AuthProvider>);
    await waitFor(() => expect(authAPI.logout).toHaveBeenCalledTimes(1));
    expect(push).toHaveBeenCalledWith('/login');
    expect(await screen.findByText('sin sesión')).toBeInTheDocument();
  });
});
