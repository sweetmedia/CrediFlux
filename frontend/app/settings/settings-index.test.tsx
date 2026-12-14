import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsSummary } from '@/lib/api/tenants';

const getSummary = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api/tenants', () => ({ tenantsAPI: { getSummary } }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));
// Sin módulos opcionales: la tarjeta de Constructora se prueba en tests/unit/constructora/settings-card.test.tsx.
vi.mock('@/lib/modules', () => ({ useModules: () => [] }));

import SettingsPage from '@/app/settings/page';

const RESUMEN: SettingsSummary = {
  alertas: [],
  politica: { tasa_min: '2.0', tasa_max: '4.5', mora_tipo: 'fixed', mora_valor: '500.00', gracia: 3, moneda: 'DOP' },
  organizacion: { business_name: 'Cooperativa San José', tax_id: '1-31-24587-3' },
  apariencia: { primary_color: '#163300', has_logo: true },
  canales: { whatsapp: true, correo: false },
  ecf: { proveedor: 'nexconnect', ambiente: 'ecf', has_api_key: true },
  roles: { total: 9, propios: 1 },
  equipo: { activos: 14, max_users: 20 },
  seguridad: { activos: 14, con_2fa: 12, require_2fa: true },
};

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/settings', element: <SettingsPage /> }], { initialEntries: ['/settings'] });
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  getSummary.mockResolvedValue(RESUMEN);
});

describe('Índice de configuración', () => {
  it('muestra las tres secciones con el estado vivo', async () => {
    montar();
    expect(await screen.findByText('2.0–4.5% · mora RD$ 500.00 tras 3 días')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Configuración' })).toBeInTheDocument();
    expect(screen.getByText(/Administración\s+—\s+Cooperativa San José/)).toBeInTheDocument();
    for (const s of ['Operación', 'Equipo y seguridad', 'Financiera y comunicación']) {
      expect(screen.getByText(s)).toBeInTheDocument();
    }
    expect(screen.getByText('NexConnect · producción · conectado')).toBeInTheDocument();
    expect(screen.getByText('9 roles · 1 propio')).toBeInTheDocument();
    expect(screen.getByText('14 activos de 20')).toBeInTheDocument();
    expect(screen.getByText('2FA: 12 de 14 usuarios')).toBeInTheDocument();
    expect(screen.getByText('RNC 1-31-24587-3')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Políticas de préstamos/ })).toHaveAttribute('href', '/settings/loans');
    expect(screen.getByRole('link', { name: /Equipo/ })).toHaveAttribute('href', '/users');
    expect(screen.getByRole('link', { name: /Canales y alertas/ })).toHaveAttribute('href', '/settings/channels');
  });

  it('mora en porcentaje y plural de roles', async () => {
    getSummary.mockResolvedValue({
      ...RESUMEN,
      politica: { ...RESUMEN.politica, mora_tipo: 'percentage', mora_valor: '5.00', gracia: 1 },
      roles: { total: 8, propios: 0 },
      equipo: { activos: 3, max_users: null },
    });
    montar();
    expect(await screen.findByText('2.0–4.5% · mora 5% tras 1 día')).toBeInTheDocument();
    expect(screen.getByText('8 roles · 0 propios')).toBeInTheDocument();
    expect(screen.getByText('3 activos')).toBeInTheDocument();
  });

  it('sin topes dice «sin tope» y sin mora lo dice', async () => {
    getSummary.mockResolvedValue({
      ...RESUMEN,
      politica: { ...RESUMEN.politica, tasa_min: null, tasa_max: null, mora_tipo: 'none', mora_valor: null },
    });
    montar();
    expect(await screen.findByText('Tasa sin tope · sin mora')).toBeInTheDocument();
  });

  it('usa el símbolo de la moneda por defecto', async () => {
    getSummary.mockResolvedValue({ ...RESUMEN, politica: { ...RESUMEN.politica, moneda: 'USD' } });
    montar();
    expect(await screen.findByText('2.0–4.5% · mora US$ 500.00 tras 3 días')).toBeInTheDocument();
  });

  it('requiere atención lista las alertas con enlace', async () => {
    getSummary.mockResolvedValue({
      ...RESUMEN,
      alertas: [
        { tipo: 'sin_2fa', severidad: 'urgente', titulo: 'Rafael (Dueño) no tiene verificación en dos pasos', detalle: 'Sin ella no puede autorizar reversiones.', href: '/users/5' },
        { tipo: 'secuencia_baja', severidad: 'revisar', titulo: 'Secuencia e-NCF 33 por debajo de 50', detalle: 'Quedan 38.', href: '/billing/sequences' },
      ],
    });
    montar();
    expect(await screen.findByText('Requiere atención · 2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Rafael \(Dueño\)/ })).toHaveAttribute('href', '/users/5');
    expect(screen.getByRole('link', { name: /Secuencia e-NCF 33/ })).toHaveAttribute('href', '/billing/sequences');
  });

  it('sin alertas no se muestra el bloque', async () => {
    montar();
    await screen.findByText('9 roles · 1 propio');
    expect(screen.queryByText(/Requiere atención/)).not.toBeInTheDocument();
  });

  it('tarjetas sin dato por permiso no se muestran', async () => {
    getSummary.mockResolvedValue({ ...RESUMEN, ecf: null, roles: null, equipo: null, seguridad: null });
    montar();
    await screen.findByText('RNC 1-31-24587-3');
    expect(screen.queryByText('Facturación electrónica')).not.toBeInTheDocument();
    expect(screen.queryByText('Roles y permisos')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Equipo/ })).not.toBeInTheDocument();
    expect(screen.getByText('Seguridad')).toBeInTheDocument();
    expect(screen.getByText('Tu perfil')).toBeInTheDocument();
    expect(screen.queryByText(/2FA:/)).not.toBeInTheDocument();
  });

  it('error de carga muestra Reintentar', async () => {
    getSummary.mockRejectedValueOnce(new Error('boom'));
    montar();
    const retry = await screen.findByRole('button', { name: /Reintentar/ });
    getSummary.mockResolvedValue(RESUMEN);
    await userEvent.click(retry);
    expect(await screen.findByText('9 roles · 1 propio')).toBeInTheDocument();
  });
});
