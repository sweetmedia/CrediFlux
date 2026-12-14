import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  uploadLogo: vi.fn(),
  removeLogo: vi.fn(),
}));
vi.mock('@/lib/api/tenants', () => ({ tenantsAPI: api }));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'owner' }, tenant: {}, isAuthenticated: true, isLoading: false, refreshTenant: vi.fn() }),
}));
const permisos = vi.hoisted(() => ({ editar: true }));
vi.mock('@/lib/permissions', () => ({
  useCan: () => (code: string) => (code === 'settings.edit' ? permisos.editar : true),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import OrganizationPage from '@/app/settings/organization/page';

const FINANCIERA = {
  id: 1,
  name: 'demo',
  business_name: 'Financiera Demo SRL',
  tax_id: '1-30-98765-4',
  email: 'info@demo.do',
  phone: '809-555-2100',
  address: 'Av. 27 de Febrero #101',
  city: 'Santiago',
  state: 'Santiago',
  country: 'República Dominicana',
  postal_code: '51000',
  timezone: 'America/Santo_Domingo',
  default_currency: 'DOP',
  subscription_plan: 'professional',
  max_users: 15,
  is_active: true,
  logo: 'https://x.test/logo.png',
};

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/settings/organization', element: <OrganizationPage /> }], {
    initialEntries: ['/settings/organization'],
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const barra = () => screen.queryByRole('region', { name: 'Cambios sin guardar' });

beforeEach(() => {
  vi.clearAllMocks();
  permisos.editar = true;
  api.getSettings.mockResolvedValue({ ...FINANCIERA });
  api.updateSettings.mockImplementation(async (d: Record<string, unknown>) => ({ message: 'ok', tenant: { ...FINANCIERA, ...d } }));
});

describe('Organización según settings.edit', () => {
  it('un visualizador ve la organización en sólo lectura, sin guardar', async () => {
    permisos.editar = false;
    montar();
    const razon = await screen.findByLabelText('Razón social');
    expect(razon).toBeDisabled();
    expect(screen.getByLabelText('RNC')).toBeDisabled();
    expect(screen.getByLabelText('Zona horaria de la financiera')).toBeDisabled();
    expect(barra()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /guardar/i })).not.toBeInTheDocument();
  });

  it('un visualizador no ve las acciones del logo', async () => {
    permisos.editar = false;
    montar();
    const logo = await screen.findByRole('region', { name: 'Logo' });
    expect(within(logo).getByRole('img', { name: 'Logo de la financiera' })).toBeInTheDocument();
    expect(within(logo).queryByRole('button', { name: /cambiar logo|subir logo|quitar/i })).not.toBeInTheDocument();
  });

  it('con settings.edit ve las acciones del logo y puede escribir', async () => {
    montar();
    const logo = await screen.findByRole('region', { name: 'Logo' });
    expect(within(logo).getByRole('button', { name: 'Cambiar logo' })).toBeInTheDocument();
    expect(within(logo).getByRole('button', { name: 'Quitar' })).toBeInTheDocument();
    expect(within(logo).getByText('PNG de 512 px o más, fondo transparente', { exact: false })).toBeInTheDocument();
    expect(screen.getByLabelText('Razón social')).not.toBeDisabled();
  });
});

describe('Organización (/settings/organization)', () => {
  it('cinco secciones numeradas en el diseño nuevo', async () => {
    montar();
    for (const [n, titulo] of [
      ['01', 'Datos de la financiera'],
      ['02', 'Dirección'],
      ['03', 'Logo'],
      ['04', 'Zona horaria'],
      ['05', 'Suscripción'],
    ]) {
      const sec = await screen.findByRole('region', { name: titulo });
      expect(sec).toHaveClass('cf-sec');
      expect(within(sec).getByText(n)).toHaveClass('cf-sec__eyebrow');
    }
    expect(screen.getByLabelText('Zona horaria de la financiera')).toHaveValue('America/Santo_Domingo');
    const sus = screen.getByRole('region', { name: 'Suscripción' });
    expect(sus).toHaveTextContent('Profesional');
    expect(sus).toHaveTextContent('15');
  });

  it('la moneda es la guardada, en sólo lectura, con enlace a Políticas', async () => {
    api.getSettings.mockResolvedValue({ ...FINANCIERA, default_currency: 'USD' });
    montar();
    const datos = await screen.findByRole('region', { name: 'Datos de la financiera' });
    expect(within(datos).getByText('Dólar estadounidense (US$)')).toBeInTheDocument();
    expect(within(datos).queryByText(/RD\$/)).not.toBeInTheDocument();
    expect(within(datos).getByRole('link', { name: 'Cámbiala en Políticas de préstamos' })).toHaveAttribute(
      'href',
      '/settings/loans#valores-por-defecto',
    );
  });

  it('razón social y RNC se guardan con un PATCH parcial', async () => {
    const user = userEvent.setup();
    montar();
    const razon = await screen.findByLabelText('Razón social');
    await user.clear(razon);
    await user.type(razon, 'Financiera Demo, S.R.L.');
    const rnc = screen.getByLabelText('RNC');
    await user.clear(rnc);
    await user.type(rnc, '1-31-00000-1');
    expect(barra()).toHaveTextContent('2 cambios sin guardar · razón social y RNC');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(api.updateSettings).toHaveBeenCalledTimes(1);
    expect(api.updateSettings).toHaveBeenCalledWith({ business_name: 'Financiera Demo, S.R.L.', tax_id: '1-31-00000-1' });
    expect(await screen.findByLabelText('Razón social')).toHaveValue('Financiera Demo, S.R.L.');
    expect(barra()).not.toBeInTheDocument();
  });

  it('sin razón social no se guarda', async () => {
    const user = userEvent.setup();
    montar();
    await user.clear(await screen.findByLabelText('Razón social'));
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(screen.getByText('Escribe la razón social.')).toBeInTheDocument();
    expect(api.updateSettings).not.toHaveBeenCalled();
  });
});

describe('el logo no se lleva el borrador', () => {
  it('editar la razón social y subir un logo deja la edición y la barra', async () => {
    const user = userEvent.setup();
    api.uploadLogo.mockResolvedValue({ message: 'ok', tenant: { ...FINANCIERA, logo: 'https://x.test/nuevo.png' } });
    montar();
    const razon = await screen.findByLabelText('Razón social');
    await user.clear(razon);
    await user.type(razon, 'Financiera Nueva SRL');
    expect(barra()).toHaveTextContent('1 cambio sin guardar · razón social');

    const archivo = new File(['png'], 'logo.png', { type: 'image/png' });
    await user.upload(screen.getByLabelText('Logo', { selector: 'input' }), archivo);
    expect(api.uploadLogo).toHaveBeenCalledWith(archivo);
    expect(await screen.findByRole('img', { name: 'Logo de la financiera' })).toHaveAttribute('src', 'https://x.test/nuevo.png');

    expect(screen.getByLabelText('Razón social')).toHaveValue('Financiera Nueva SRL');
    expect(barra()).toHaveTextContent('1 cambio sin guardar · razón social');
  });

  it('quitar el logo tampoco borra lo editado', async () => {
    const user = userEvent.setup();
    api.removeLogo.mockResolvedValue({ message: 'ok', tenant: { ...FINANCIERA, logo: null } });
    montar();
    const ciudad = await screen.findByLabelText('Ciudad');
    await user.clear(ciudad);
    await user.type(ciudad, 'La Vega');
    await user.click(screen.getByRole('button', { name: 'Quitar' }));
    await user.click(await screen.findByRole('button', { name: 'Quitar logo' }));
    expect(await screen.findByText('Sin logo')).toBeInTheDocument();
    expect(screen.getByLabelText('Ciudad')).toHaveValue('La Vega');
    expect(barra()).toHaveTextContent('1 cambio sin guardar · ciudad');
  });
});
