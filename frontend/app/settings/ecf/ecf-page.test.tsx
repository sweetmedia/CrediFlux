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
  ecf_auto_emision: false,
  ecf_modo_emision: 'inmediato',
  ecf_hora_cierre: '23:00:00',
  ecf_auto_desde: null,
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

  it.each([
    ['nexconnect', ['01', '02', '03', '04']],
    ['direct', ['01', '02', '03']],
    ['none', ['01', '02']],
  ])('con %s las secciones visibles se numeran sin saltos', async (proveedor, numeros) => {
    api.getProviderConfig.mockResolvedValue({ ...CONFIG, ecf_provider: proveedor });
    const { container } = montar();
    await screen.findByRole('heading', { name: 'Facturación electrónica' });
    await waitFor(() =>
      expect([...container.querySelectorAll('.cf-sec__eyebrow')].map((e) => e.textContent)).toEqual(numeros),
    );
  });

  it('cambiar de proveedor con comprobantes por emitir muestra el 400 del servidor', async () => {
    const user = userEvent.setup();
    const msg = 'Hay comprobantes por emitir; espere a que salgan o cancélelos antes de cambiar de proveedor.';
    api.updateProviderConfig.mockRejectedValue(error400({ ecf_provider: [msg] }));
    montar();
    await screen.findByText('nxc_live_••••4f2a');
    await user.click(radio('DGII directo'));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await user.click(await screen.findByRole('button', { name: 'Cambiar proveedor' }));
    expect(await screen.findByText(msg)).toBeInTheDocument();
  });

  describe('Emisión automática por cobro', () => {
    const TEXTO_FIJO =
      'Cada cobro genera un comprobante por los intereses y la mora. El capital no se factura. No facture a mano esos mismos cobros en NexFacturas.';
    const interruptor = () => screen.getByRole('checkbox', { name: 'Emitir un comprobante automáticamente por cada cobro' });

    it('el interruptor refleja el valor del servidor y muestra el texto fijo', async () => {
      api.getProviderConfig.mockResolvedValue({ ...CONFIG, ecf_auto_emision: true, ecf_auto_desde: '2026-12-10T15:00:00Z' });
      montar();
      await screen.findByText('nxc_live_••••4f2a');
      expect(screen.getByRole('heading', { name: 'Emisión automática por cobro' })).toBeInTheDocument();
      expect(interruptor()).toBeChecked();
      expect(screen.getByText(TEXTO_FIJO)).toBeInTheDocument();
      expect(screen.getByText(/^Activa desde 10\/12\/2026$/)).toBeInTheDocument();
    });

    it('apagada no dice desde cuándo y el interruptor está apagado', async () => {
      montar();
      await screen.findByText('nxc_live_••••4f2a');
      expect(interruptor()).not.toBeChecked();
      expect(screen.queryByText(/Activa desde/)).not.toBeInTheDocument();
    });

    it('la hora de cierre solo aparece en modo «Al cierre del día»', async () => {
      const user = userEvent.setup();
      montar();
      await screen.findByText('nxc_live_••••4f2a');
      const modo = screen.getByRole('combobox', { name: 'Cuándo se emite' });
      expect(modo).toHaveValue('inmediato');
      expect(screen.getByRole('option', { name: 'Al momento' })).toBeInTheDocument();
      expect(screen.queryByLabelText('Hora de cierre')).not.toBeInTheDocument();
      await user.selectOptions(modo, 'cierre_dia');
      expect(screen.getByLabelText('Hora de cierre')).toHaveValue('23:00');
      await user.selectOptions(modo, 'inmediato');
      expect(screen.queryByLabelText('Hora de cierre')).not.toBeInTheDocument();
    });

    it('activar manda el PATCH con los tres campos', async () => {
      const user = userEvent.setup();
      api.updateProviderConfig.mockResolvedValue({ ...CONFIG, ecf_auto_emision: true, ecf_auto_desde: '2026-12-10T15:00:00Z' });
      montar();
      await screen.findByText('nxc_live_••••4f2a');
      await user.click(interruptor());
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      await waitFor(() =>
        expect(api.updateProviderConfig).toHaveBeenCalledWith({
          ecf_auto_emision: true,
          ecf_modo_emision: 'inmediato',
          ecf_hora_cierre: '23:00',
        }),
      );
      expect(toast.success).toHaveBeenCalled();
      expect(await screen.findByText(/^Activa desde /)).toBeInTheDocument();
    });

    it('un 400 de RNC distinto sale junto al interruptor, enlazado con aria-describedby', async () => {
      const user = userEvent.setup();
      const msg = 'El RNC del emisor de la clave (131000000) no coincide con el RNC de la empresa (101000000).';
      api.updateProviderConfig.mockRejectedValue(error400({ ecf_auto_emision: [msg] }));
      montar();
      await screen.findByText('nxc_live_••••4f2a');
      await user.click(interruptor());
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      const aviso = await screen.findByText(msg);
      expect(interruptor()).toHaveAttribute('aria-invalid', 'true');
      expect(interruptor().getAttribute('aria-describedby') ?? '').toContain(aviso.id);
      expect(aviso.id).not.toBe('');
      expect(screen.queryByText(/No se guardaron los cambios/)).not.toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
    });

    it('cambiar de proveedor con la emisión activa: el 400 se ve junto al interruptor, sin texto crudo', async () => {
      const user = userEvent.setup();
      const msg = 'La emisión automática sólo está disponible con NexConnect. Desactive primero la «emisión automática».';
      api.getProviderConfig.mockResolvedValue({ ...CONFIG, ecf_auto_emision: true, ecf_auto_desde: '2026-12-10T15:00:00Z' });
      api.updateProviderConfig.mockRejectedValue(error400({ ecf_auto_emision: [msg] }));
      montar();
      await screen.findByText('nxc_live_••••4f2a');
      await user.click(radio('DGII directo'));
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      await user.click(await screen.findByRole('button', { name: 'Cambiar proveedor' }));
      expect(await screen.findByText(msg)).toBeInTheDocument();
      expect(screen.getAllByText(msg)).toHaveLength(1);
      expect(screen.queryByText(/No se guardaron los cambios/)).not.toBeInTheDocument();
    });

    it('quitar la key con la emisión activa: el 400 se ve junto al interruptor', async () => {
      const user = userEvent.setup();
      const msg = 'Configure la API key de NexConnect antes de activar la emisión automática. Desactive primero la «emisión automática».';
      api.getProviderConfig.mockResolvedValue({ ...CONFIG, ecf_auto_emision: true });
      api.updateProviderConfig.mockRejectedValue(error400({ ecf_auto_emision: [msg] }));
      montar();
      await screen.findByText('nxc_live_••••4f2a');
      await user.click(screen.getByRole('button', { name: 'Quitar' }));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Quitar API key' }));
      expect(await screen.findByText(msg)).toBeInTheDocument();
      expect(screen.getAllByText(msg)).toHaveLength(1);
    });

    it('sin billing.config el interruptor y el modo están deshabilitados', async () => {
      sesion.negar.add('billing.config');
      montar();
      await screen.findByText('nxc_live_••••4f2a');
      expect(interruptor()).toBeDisabled();
      expect(screen.getByRole('combobox', { name: 'Cuándo se emite' })).toBeDisabled();
    });
  });
});
