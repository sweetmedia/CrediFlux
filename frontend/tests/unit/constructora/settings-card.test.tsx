import { screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));

import SettingsPage from '@/app/settings/page';

const show = () => renderWithQuery(<MemoryRouter><SettingsPage /></MemoryRouter>);

describe('Configuración: tarjeta de Constructora', () => {
  beforeEach(() => vi.clearAllMocks());

  it('aparece con el módulo y el permiso, y lleva a /settings/constructora', () => {
    auth.current = authValue({ permissions: ['constructora.settings'] });
    show();
    const link = screen.getByRole('link', { name: /Constructora/ });
    expect(link.getAttribute('href')).toBe('/settings/constructora');
  });

  it('no aparece sin el permiso', () => {
    auth.current = authValue({ permissions: ['constructora.sales.view'] });
    show();
    expect(screen.queryByRole('link', { name: /Constructora/ })).toBeNull();
  });

  it('no aparece sin el módulo en la cuenta, aunque sea el dueño', () => {
    auth.current = authValue({ modules: ['loans'], owner: true });
    show();
    expect(screen.queryByRole('link', { name: /Constructora/ })).toBeNull();
  });
});
