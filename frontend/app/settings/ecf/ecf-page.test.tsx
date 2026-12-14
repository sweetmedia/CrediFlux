import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ECFProviderConfig, ECFProviderStatus } from '@/types/billing';

const api = vi.hoisted(() => ({ getProviderConfig: vi.fn(), updateProviderConfig: vi.fn(), testProviderConnection: vi.fn() }));
vi.mock('@/lib/api/billing', () => ({ billingAPI: api }));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const sesion = vi.hoisted(() => ({ negar: new Set<string>() }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !sesion.negar.has(code) }));

import ECFSettingsPage from '@/app/settings/ecf/page';

const CONFIG: ECFProviderConfig = {
  ecf_provider: 'nexconnect',
  dgii_environment: 'ecf',
  has_api_key: true,
  api_key_hint: 'nxc_live_••••4f2a',
  is_test_key: false,
  webhook_registered: true,
  ecf_provider_choices: [
    { value: 'nexconnect', label: 'NexConnect' },
    { value: 'direct', label: 'DGII directo' },
    { value: 'none', label: 'Sin facturación' },
  ],
  dgii_environment_choices: [
    { value: 'testecf', label: 'Pre-Certificación' },
    { value: 'certecf', label: 'Certificación' },
    { value: 'ecf', label: 'Producción' },
  ],
};

function montar() {
  const router = createMemoryRouter([{ path: '/settings/ecf', element: <ECFSettingsPage /> }], { initialEntries: ['/settings/ecf'] });
  return render(<RouterProvider router={router} />);
}

function error400(data: Record<string, string[]>) {
  const err = new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, {
    status: 400,
    statusText: 'Bad Request',
    data,
    headers: {},
    config: { headers: {} } as never,
  });
  return err;
}

const radio = (nombre: string) => screen.getByRole('radio', { name: nombre });

beforeEach(() => {
  vi.clearAllMocks();
  sesion.negar.clear();
  api.getProviderConfig.mockResolvedValue(CONFIG);
});

describe('Facturación electrónica', () => {
  it('muestra el encabezado y la pista de la key, no el input', async () => {
    montar();
    expect(await screen.findByRole('heading', { name: 'Facturación electrónica' })).toBeInTheDocument();
    expect(screen.getByText('Elige cómo se emiten tus comprobantes electrónicos ante la DGII.')).toBeInTheDocument();
    expect(screen.getByText('nxc_live_••••4f2a')).toBeInTheDocument();
    expect(screen.getByText('Guardada')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/nxc_/)).not.toBeInTheDocument();
    expect(radio('NexConnect')).toBeChecked();
    expect(screen.getByText('Cambiar de proveedor o de ambiente, y guardar o quitar la key, queda en la bitácora.')).toBeInTheDocument();
  });

  it('elegir producción con key de prueba avisa antes de guardar y el 400 del servidor se ve en la key', async () => {
    const user = userEvent.setup();
    api.getProviderConfig.mockResolvedValue({ ...CONFIG, dgii_environment: 'testecf', api_key_hint: 'nxc_test_••••9z9z', is_test_key: true });
    api.updateProviderConfig.mockRejectedValue(error400({ api_key: ['En producción hace falta una key nxc_live_.'] }));
    montar();
    await screen.findByText('nxc_test_••••9z9z');
    expect(screen.queryByText(/no puede emitir en Producción/)).not.toBeInTheDocument();
    await user.click(radio('Producción · ecf'));
    expect(screen.getByText(/La API key guardada es de pruebas \(nxc_test_\): no puede emitir en Producción/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('En producción hace falta una key nxc_live_.')).toBeInTheDocument();
    expect(api.updateProviderConfig).toHaveBeenCalledWith({ dgii_environment: 'ecf' });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('proveedor dgmax muestra el aviso y ninguna tarjeta marcada', async () => {
    api.getProviderConfig.mockResolvedValue({ ...CONFIG, ecf_provider: 'dgmax' });
    montar();
    expect(await screen.findByText(/Proveedor actual: DGMax\.do \(ya no se ofrece\)\. Elige uno de estos\./)).toBeInTheDocument();
    for (const n of ['NexConnect', 'DGII directo', 'Sin facturación']) expect(radio(n)).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled();
  });

  it('probar ahora muestra latencia, hora y último e-CF', async () => {
    const user = userEvent.setup();
    const resultado: ECFProviderStatus = {
      status: 'online',
      environment: 'ecf',
      latency_ms: 840,
      checked_at: new Date().toISOString(),
      ultimo_ecf: { encf: 'E320000000287', fecha: new Date().toISOString() },
    };
    api.testProviderConnection.mockResolvedValue(resultado);
    montar();
    await screen.findByText('nxc_live_••••4f2a');
    await user.click(screen.getByRole('button', { name: 'Probar ahora' }));
    expect(await screen.findByText('Conectado')).toBeInTheDocument();
    expect(screen.getByText('840 ms')).toBeInTheDocument();
    expect(screen.getByText(/^hoy \d{2}:\d{2}$/)).toBeInTheDocument();
    expect(screen.getByText('E320000000287')).toBeInTheDocument();
    expect(screen.getByText('Producción', { selector: 'span.cf-mono, span:not(.cf-btn)' })).toBeInTheDocument();
  });

  it('una prueba sin configurar no trae latencia ni hora y se ve sin romperse', async () => {
    const user = userEvent.setup();
    api.testProviderConnection.mockResolvedValue({ status: 'not_configured', error: 'Falta la API key de NexConnect.' });
    montar();
    await screen.findByText('nxc_live_••••4f2a');
    await user.click(screen.getByRole('button', { name: 'Probar ahora' }));
    expect(await screen.findByText('No configurado')).toBeInTheDocument();
    expect(screen.getByText('Falta la API key de NexConnect.')).toBeInTheDocument();
    expect(screen.queryByText(/ ms$/)).not.toBeInTheDocument();
  });

  it('sin billing.config no hay Guardar y todo está deshabilitado', async () => {
    sesion.negar.add('billing.config');
    montar();
    await screen.findByText('nxc_live_••••4f2a');
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument();
    for (const n of ['NexConnect', 'DGII directo', 'Sin facturación']) expect(radio(n)).toBeDisabled();
    for (const n of ['Pruebas · testecf', 'Certificación · certecf', 'Producción · ecf']) expect(radio(n)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reemplazar' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Quitar' })).toBeDisabled();
  });

  it('quitar la key pide confirmación y manda clear_api_key', async () => {
    const user = userEvent.setup();
    api.updateProviderConfig.mockResolvedValue({ ...CONFIG, has_api_key: false, api_key_hint: null, is_test_key: null });
    montar();
    await screen.findByText('nxc_live_••••4f2a');
    await user.click(screen.getByRole('button', { name: 'Quitar' }));
    const dialogo = await screen.findByRole('alertdialog');
    expect(api.updateProviderConfig).not.toHaveBeenCalled();
    await user.click(within(dialogo).getByRole('button', { name: 'Quitar API key' }));
    await waitFor(() => expect(api.updateProviderConfig).toHaveBeenCalledWith({ clear_api_key: true }));
    expect(await screen.findByPlaceholderText(/nxc_/)).toBeInTheDocument();
  });

  it('reemplazar la key valida el prefijo y manda api_key', async () => {
    const user = userEvent.setup();
    api.updateProviderConfig.mockResolvedValue({ ...CONFIG, api_key_hint: 'nxc_live_••••abcd' });
    montar();
    await screen.findByText('nxc_live_••••4f2a');
    await user.click(screen.getByRole('button', { name: 'Reemplazar' }));
    const campo = screen.getByPlaceholderText(/nxc_/);
    await user.type(campo, 'malaclave');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('La API key de NexConnect empieza por nxc_test_ o nxc_live_.')).toBeInTheDocument();
    expect(api.updateProviderConfig).not.toHaveBeenCalled();
    await user.clear(campo);
    await user.type(campo, 'nxc_live_zzzzabcd');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(api.updateProviderConfig).toHaveBeenCalledWith({ api_key: 'nxc_live_zzzzabcd' }));
    expect(await screen.findByText('nxc_live_••••abcd')).toBeInTheDocument();
  });

  it('DGII directo enlaza Certificados y Secuencias y oculta la key', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('nxc_live_••••4f2a');
    await user.click(radio('DGII directo'));
    expect(screen.getByRole('link', { name: 'Certificados' })).toHaveAttribute('href', '/billing/certificates');
    expect(screen.getByRole('link', { name: 'Secuencias' })).toHaveAttribute('href', '/billing/sequences');
    expect(screen.queryByText('API key de NexConnect')).not.toBeInTheDocument();
  });
  it('una key escrita y luego oculta al dejar NexConnect no cuenta como cambio', async () => {
    const user = userEvent.setup();
    api.getProviderConfig.mockResolvedValue({ ...CONFIG, ecf_provider: 'direct', has_api_key: false, api_key_hint: null, is_test_key: null });
    montar();
    await screen.findByRole('link', { name: 'Certificados' });
    await user.click(radio('NexConnect'));
    await user.type(screen.getByPlaceholderText(/nxc_/), 'nxc_live_zzzzabcd');
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled();
    await user.click(radio('DGII directo'));
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled();
  });

  it('una key escrita y luego oculta al dejar NexConnect no se manda', async () => {
    const user = userEvent.setup();
    api.updateProviderConfig.mockResolvedValue({ ...CONFIG, ecf_provider: 'direct' });
    montar();
    await screen.findByText('nxc_live_••••4f2a');
    await user.click(screen.getByRole('button', { name: 'Reemplazar' }));
    await user.type(screen.getByPlaceholderText(/nxc_/), 'nxc_live_zzzzabcd');
    await user.click(radio('DGII directo'));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await user.click(await screen.findByRole('button', { name: 'Cambiar proveedor' }));
    await waitFor(() => expect(api.updateProviderConfig).toHaveBeenCalledWith({ ecf_provider: 'direct' }));
  });
});
