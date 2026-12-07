import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: nav.push, replace: vi.fn() }) }));
vi.mock('@/lib/api/auth', () => ({
  authAPI: {
    isAuthenticated: vi.fn(() => true), getStoredUser: vi.fn(() => null), getStoredTenant: vi.fn(() => null),
    getProfile: vi.fn(), logout: vi.fn(),
  },
}));
vi.mock('@/lib/api/tenants', () => ({ tenantsAPI: { getSettings: vi.fn() } }));

import { AuthProvider } from '@/lib/contexts/AuthContext';
import { authAPI } from '@/lib/api/auth';
import { tenantsAPI } from '@/lib/api/tenants';

function mountAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<AuthProvider><span>hijo</span></AuthProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.setItem('access_token', 'viejo');
  localStorage.setItem('refresh_token', 'viejo-r');
  vi.mocked(authAPI.isAuthenticated).mockReturnValue(true);
  vi.mocked(authAPI.getProfile).mockRejectedValue(new Error('401'));
});
afterEach(() => { localStorage.clear(); window.history.pushState({}, '', '/'); });

describe('AuthProvider en páginas sin sesión', () => {
  it.each(['/disponibilidad', '/disponibilidad/'])('%s: no pide perfil ni tenant, no navega y deja los tokens', async (ruta) => {
    const { findByText } = mountAt(ruta);
    await findByText('hijo');
    await new Promise((r) => setTimeout(r, 20));
    expect(authAPI.getProfile).not.toHaveBeenCalled();
    expect(tenantsAPI.getSettings).not.toHaveBeenCalled();
    expect(nav.push).not.toHaveBeenCalled();
    expect(localStorage.getItem('access_token')).toBe('viejo');
    expect(localStorage.getItem('refresh_token')).toBe('viejo-r');
  });

  it('/login sigue como antes: pide el perfil', async () => {
    mountAt('/login');
    await waitFor(() => expect(authAPI.getProfile).toHaveBeenCalledTimes(1));
  });
});
