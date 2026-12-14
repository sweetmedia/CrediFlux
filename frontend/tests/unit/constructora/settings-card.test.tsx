import { screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import type { SettingsSummary } from '@/lib/api/tenants';

const auth = vi.hoisted(() => ({ current: null as unknown }));
const getSummary = vi.hoisted(() => vi.fn());
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('@/lib/api/tenants', () => ({ tenantsAPI: { getSummary } }));

import SettingsPage from '@/app/settings/page';

const RESUMEN: SettingsSummary = {
  alertas: [],
  politica: { tasa_min: '2.0', tasa_max: '4.5', mora_tipo: 'fixed', mora_valor: '500.00', gracia: 3, moneda: 'DOP' },
  organizacion: { business_name: 'Martinsa', tax_id: '1-31-24587-3' },
  apariencia: { primary_color: '#163300', has_logo: true },
  canales: { whatsapp: true, correo: false },
  ecf: null,
  roles: null,
  equipo: null,
  seguridad: null,
};

const show = () => renderWithQuery(<MemoryRouter><SettingsPage /></MemoryRouter>);
/** La página ya cargó: están las tarjetas de siempre. */
const loaded = () => screen.findByRole('link', { name: /Organización/ });

describe('Configuración: tarjeta de Constructora', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSummary.mockResolvedValue(RESUMEN);
  });

  it('aparece con el módulo y el permiso, y lleva a /settings/constructora', async () => {
    auth.current = authValue({ permissions: ['constructora.settings'] });
    show();
    const link = await screen.findByRole('link', { name: /Constructora/ });
    expect(link.getAttribute('href')).toBe('/settings/constructora');
  });

  it('no aparece sin el permiso', async () => {
    auth.current = authValue({ permissions: ['constructora.sales.view'] });
    show();
    await loaded();
    expect(screen.queryByRole('link', { name: /Constructora/ })).toBeNull();
  });

  it('no aparece sin el módulo en la cuenta, aunque sea el dueño', async () => {
    auth.current = authValue({ modules: ['loans'], owner: true });
    show();
    await loaded();
    expect(screen.queryByRole('link', { name: /Constructora/ })).toBeNull();
  });
});
