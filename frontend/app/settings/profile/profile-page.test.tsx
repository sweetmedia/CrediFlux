import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ updateProfile: vi.fn(), getProfile: vi.fn() }));
vi.mock('@/lib/api/auth', () => ({ authAPI: api }));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const sesion = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  refreshUser: vi.fn(),
  negar: new Set<string>(),
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ user: sesion.user, tenant: null, isAuthenticated: true, isLoading: false, refreshUser: sesion.refreshUser }),
}));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !sesion.negar.has(code) }));

import ProfilePage from '@/app/settings/profile/page';

const USUARIO = {
  id: 7,
  email: 'ana@demo.do',
  first_name: 'Ana',
  last_name: 'Pérez',
  full_name: 'Ana Pérez',
  phone: '809-555-0101',
  job_title: 'Oficial de crédito',
  department: 'Créditos',
  bio: '',
  avatar: null,
  receive_notifications: true,
  is_2fa_enabled: false,
  role: 'loan_officer',
  is_tenant_owner: false,
};

function montar() {
  const router = createMemoryRouter([{ path: '/settings/profile', element: <ProfilePage /> }], { initialEntries: ['/settings/profile'] });
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  sesion.user = { ...USUARIO };
  sesion.negar.clear();
  api.updateProfile.mockImplementation(async (d: Record<string, unknown>) => ({ ...USUARIO, ...d }));
});

describe('Mi perfil', () => {
  it('muestra la sección «Tus datos» y el correo sin poder editarlo', async () => {
    montar();
    expect(await screen.findByRole('heading', { name: 'Mi perfil' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Tus datos' })).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre')).toHaveValue('Ana');
    expect(screen.getByLabelText('Cargo')).toHaveValue('Oficial de crédito');
    const correo = screen.getByLabelText('Correo');
    expect(correo).toHaveValue('ana@demo.do');
    expect(correo).toHaveAttribute('readonly');
    // Sin cambios no hay barra de guardado.
    expect(screen.queryByRole('region', { name: 'Cambios sin guardar' })).not.toBeInTheDocument();
  });

  it('guarda sólo lo que cambió y la barra lo cuenta', async () => {
    const user = userEvent.setup();
    montar();
    const tel = await screen.findByLabelText('Teléfono');
    await user.clear(tel);
    await user.type(tel, '809-555-0199');
    await user.type(screen.getByLabelText('Departamento'), ' y cobros');
    const barra = screen.getByRole('region', { name: 'Cambios sin guardar' });
    expect(barra).toHaveTextContent('2 cambios sin guardar · teléfono y departamento');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(api.updateProfile).toHaveBeenCalledTimes(1);
    expect(api.updateProfile).toHaveBeenCalledWith({ phone: '809-555-0199', department: 'Créditos y cobros' });
    expect(sesion.refreshUser).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Perfil guardado.');
  });

  it('«Descartar» vuelve a los datos guardados', async () => {
    const user = userEvent.setup();
    montar();
    const nombre = await screen.findByLabelText('Nombre');
    await user.clear(nombre);
    await user.type(nombre, 'Anabel');
    expect(screen.getByRole('region', { name: 'Cambios sin guardar' })).toHaveTextContent('1 cambio sin guardar · nombre');
    await user.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(screen.getByLabelText('Nombre')).toHaveValue('Ana');
    expect(screen.queryByRole('region', { name: 'Cambios sin guardar' })).not.toBeInTheDocument();
    expect(api.updateProfile).not.toHaveBeenCalled();
  });

  it('nombre vacío no se guarda', async () => {
    const user = userEvent.setup();
    montar();
    await user.clear(await screen.findByLabelText('Nombre'));
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(screen.getByText('Escribe tu nombre.')).toBeInTheDocument();
    expect(api.updateProfile).not.toHaveBeenCalled();
  });

  it('se abre sin settings.view (es de cada usuario)', async () => {
    sesion.negar.add('settings.view');
    montar();
    expect(await screen.findByRole('heading', { name: 'Mi perfil' })).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre')).not.toBeDisabled();
    expect(screen.queryByRole('link', { name: 'Configuración' })).not.toBeInTheDocument();
  });
});
