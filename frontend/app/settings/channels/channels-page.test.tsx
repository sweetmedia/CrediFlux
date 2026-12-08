import { render, screen, waitFor, within } from '@testing-library/react';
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

import ChannelsPage from '@/app/settings/channels/page';

const FINANCIERA = {
  id: 1,
  business_name: 'Financiera Demo',
  email: 'info@demo.do',
  whatsapp_phone_id: '111222333',
  whatsapp_business_account_id: '999888',
  has_whatsapp_token: true,
  has_whatsapp_verify_token: false,
  notification_email_from: 'avisos@demo.do',
  smtp_host: 'smtp.demo.do',
  smtp_port: 587,
  smtp_username: 'avisos@demo.do',
  has_smtp_password: true,
  smtp_use_tls: true,
  smtp_use_ssl: false,
  imap_host: '',
  imap_port: 993,
  imap_username: '',
  has_imap_password: false,
  imap_use_ssl: true,
};

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/settings/channels', element: <ChannelsPage /> }], {
    initialEntries: ['/settings/channels'],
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
  api.getSettings.mockResolvedValue({ ...FINANCIERA });
  api.updateSettings.mockResolvedValue({ message: 'ok', tenant: { ...FINANCIERA } });
});

describe('Canales y alertas (/settings/channels)', () => {
  it('tres secciones; recordatorios enlaza a la política sin duplicar campos', async () => {
    montar();
    for (const [n, titulo] of [
      ['01', 'WhatsApp Business'],
      ['02', 'Correo'],
      ['03', 'Recordatorios a clientes'],
    ]) {
      const sec = await screen.findByRole('region', { name: titulo });
      expect(sec).toHaveClass('cf-sec');
      expect(within(sec).getByText(n)).toHaveClass('cf-sec__eyebrow');
    }
    const rec = screen.getByRole('region', { name: 'Recordatorios a clientes' });
    expect(within(rec).getByRole('link', { name: /Políticas de préstamos/ })).toHaveAttribute('href', '/settings/loans#recordatorios');
    expect(within(rec).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Correo remitente de avisos')).toHaveValue('avisos@demo.do');
  });

  it('el token guardado se ve como «Guardado» y no se manda si no se tocó', async () => {
    const user = userEvent.setup();
    montar();
    const wa = await screen.findByRole('region', { name: 'WhatsApp Business' });
    expect(within(wa).getByText('Guardado')).toBeInTheDocument();
    expect(within(wa).getByRole('button', { name: 'Reemplazar token de acceso' })).toBeInTheDocument();
    // El verify token no está guardado: se escribe directo.
    expect(within(wa).getByLabelText('Verify token del webhook')).toHaveValue('');

    const id = within(wa).getByLabelText('Phone number ID');
    await user.clear(id);
    await user.type(id, '444555666');
    expect(screen.getByRole('region', { name: 'Cambios sin guardar' })).toHaveTextContent('1 cambio sin guardar · phone number id');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(api.updateSettings).toHaveBeenCalledTimes(1);
    const cuerpo = api.updateSettings.mock.calls[0][0];
    expect(cuerpo).toEqual({ whatsapp_phone_id: '444555666' });
    expect(cuerpo).not.toHaveProperty('whatsapp_token');
  });

  it('«Reemplazar» manda el token nuevo; vacío no borra el guardado', async () => {
    const user = userEvent.setup();
    montar();
    const wa = await screen.findByRole('region', { name: 'WhatsApp Business' });
    await user.click(within(wa).getByRole('button', { name: 'Reemplazar token de acceso' }));
    const token = within(wa).getByLabelText('Token de acceso nuevo');
    // Escrito y borrado: no es un cambio.
    await user.type(token, 'x');
    await user.clear(token);
    expect(screen.queryByRole('region', { name: 'Cambios sin guardar' })).not.toBeInTheDocument();
    await user.type(token, 'EAAnuevo');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(api.updateSettings).toHaveBeenCalledWith({ whatsapp_token: 'EAAnuevo' });
    // Guardado: sin cambio fantasma, el token vuelve a «Guardado» y no queda en el borrador.
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Cambios sin guardar' })).not.toBeInTheDocument());
    expect(within(wa).getByText('Guardado')).toBeInTheDocument();
    expect(within(wa).queryByLabelText('Token de acceso nuevo')).not.toBeInTheDocument();
    await user.click(within(wa).getByRole('button', { name: 'Reemplazar token de acceso' }));
    expect(within(wa).getByLabelText('Token de acceso nuevo')).toHaveValue('');
    expect(api.updateSettings).toHaveBeenCalledTimes(1);
  });

  it('una contraseña SMTP nueva, sin token previo de respuesta, tampoco deja cambio fantasma', async () => {
    const user = userEvent.setup();
    api.updateSettings.mockResolvedValue({});
    montar();
    const correo = await screen.findByRole('region', { name: 'Correo' });
    await user.click(within(correo).getByRole('button', { name: 'Reemplazar contraseña smtp' }));
    await user.type(within(correo).getByLabelText('Contraseña SMTP nueva'), 'clave nueva ');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(api.updateSettings).toHaveBeenCalledWith({ smtp_password: 'clave nueva ' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Cambios sin guardar' })).not.toBeInTheDocument());
    expect(within(correo).getByText('Guardada')).toBeInTheDocument();
  });

  it('la contraseña SMTP guardada se ve como «Guardada» y la configuración rápida llena los servidores', async () => {
    const user = userEvent.setup();
    montar();
    const correo = await screen.findByRole('region', { name: 'Correo' });
    expect(within(correo).getByText('Guardada')).toBeInTheDocument();
    await user.click(within(correo).getByRole('button', { name: 'Gmail' }));
    expect(within(correo).getByLabelText('Servidor SMTP')).toHaveValue('smtp.gmail.com');
    expect(within(correo).getByLabelText('Servidor IMAP')).toHaveValue('imap.gmail.com');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    const cuerpo = api.updateSettings.mock.calls[0][0];
    expect(cuerpo).toEqual({ smtp_host: 'smtp.gmail.com', imap_host: 'imap.gmail.com' });
    expect(cuerpo).not.toHaveProperty('smtp_password');
  });

  it('sin settings.edit todo en sólo lectura', async () => {
    permisos.editar = false;
    montar();
    const wa = await screen.findByRole('region', { name: 'WhatsApp Business' });
    expect(within(wa).getByLabelText('Phone number ID')).toBeDisabled();
    expect(within(wa).queryByRole('button', { name: /Reemplazar/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Correo remitente de avisos')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Gmail' })).not.toBeInTheDocument();
  });
});
