import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn() }));
vi.mock('@/lib/api/tenants', () => ({ tenantsAPI: api }));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'owner' }, tenant: {}, isAuthenticated: true, isLoading: false, refreshTenant: vi.fn() }),
}));
const permisos = vi.hoisted(() => ({ editar: true }));
vi.mock('@/lib/permissions', () => ({
  useCan: () => (code: string) => (code === 'settings.edit' ? permisos.editar : true),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import AppearancePage from '@/app/settings/appearance/page';

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/settings/appearance', element: <AppearancePage /> }], {
    initialEntries: ['/settings/appearance'],
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  permisos.editar = true;
  api.getSettings.mockResolvedValue({ id: 1, business_name: 'Demo', primary_color: '#163300' });
  api.updateSettings.mockImplementation(async (d: Record<string, unknown>) => ({ message: 'ok', tenant: { id: 1, ...d } }));
});

describe('Apariencia (/settings/appearance)', () => {
  it('muestra el color guardado y su vista previa', async () => {
    montar();
    const sec = await screen.findByRole('region', { name: 'Color de la financiera' });
    expect(within(sec).getByText('01')).toHaveClass('cf-sec__eyebrow');
    expect(within(sec).getByLabelText('Color en hexadecimal')).toHaveValue('#163300');
    expect(within(sec).getByRole('radio', { name: /#163300/i })).toBeChecked();
    expect(within(sec).getByTestId('vista-previa-color')).toBeInTheDocument();
  });

  it('rechaza «#12345» sin llamar a la API', async () => {
    const user = userEvent.setup();
    montar();
    const hex = await screen.findByLabelText('Color en hexadecimal');
    await user.clear(hex);
    await user.type(hex, '#12345');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(screen.getByText('Escribe un color como #163300.')).toBeInTheDocument();
    expect(api.updateSettings).not.toHaveBeenCalled();
  });

  it('una muestra cambia el color y se guarda sólo ese campo', async () => {
    const user = userEvent.setup();
    montar();
    const sec = await screen.findByRole('region', { name: 'Color de la financiera' });
    const radios = within(sec).getAllByRole('radio');
    const otra = radios.find((r) => !(r as HTMLInputElement).checked)!;
    await user.click(otra);
    const valor = (within(sec).getByLabelText('Color en hexadecimal') as HTMLInputElement).value;
    expect(valor).not.toBe('#163300');
    expect(screen.getByRole('region', { name: 'Cambios sin guardar' })).toHaveTextContent('1 cambio sin guardar · color');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(api.updateSettings).toHaveBeenCalledWith({ primary_color: valor });
  });

  it('sin settings.edit no se puede cambiar', async () => {
    permisos.editar = false;
    montar();
    expect(await screen.findByLabelText('Color en hexadecimal')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).not.toBeInTheDocument();
  });
});
