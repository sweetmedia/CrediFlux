import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppearanceProvider } from '@/lib/design-system/AppearanceProvider';
import { AppLayout, sinBarraInferior } from './AppLayout';

const auth = vi.hoisted(() => ({
  isAuthenticated: true,
  isLoading: false,
  user: { first_name: 'María', last_name: 'Fernández', full_name: 'María Fernández', role: 'admin', is_tenant_owner: false, permissions: ['customers.view', 'loans.view'] },
  tenant: { id: 1, name: 'coop-san-jose', business_name: 'Cooperativa San José', subscription_plan: 'basic', is_active: true },
  logout: vi.fn(),
}));

const getPendientesContador = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api/billing', () => ({ billingAPI: { getPendientesContador } }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/components/AIChatBubble', () => ({ AIChatBubble: () => <div data-testid="ai-bubble" /> }));

let movil = false;

beforeEach(() => {
  movil = false;
  getPendientesContador.mockReset();
  getPendientesContador.mockResolvedValue({ total: 0 });
  auth.isAuthenticated = true;
  auth.user.permissions = ['customers.view', 'loans.view', 'ai.access'];
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('max-width: 767px') ? movil : false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => vi.unstubAllGlobals());

function montar(ruta: string) {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <AppearanceProvider>
            <AppLayout>
              <label>
                Monto
                <input />
              </label>
            </AppLayout>
          </AppearanceProvider>
        ),
      },
    ],
    { initialEntries: [ruta] },
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const barraInferior = () => screen.queryByRole('navigation', { name: 'Navegación inferior' });

describe('AppLayout en móvil', () => {
  beforeEach(() => {
    movil = true;
  });

  it('tiene barra inferior con Cobrar al centro hacia /payments/new', () => {
    montar('/dashboard');
    const nav = barraInferior();
    expect(nav).toBeInTheDocument();
    const enlaces = within(nav!).getAllByRole('link');
    expect(enlaces.map((a) => a.textContent)).toEqual(['Inicio', 'Clientes', 'Cobrar', 'Préstamos', 'Más']);
    expect(enlaces[2]).toHaveAttribute('href', '/payments/new');
    expect(enlaces[0]).toHaveAttribute('aria-current', 'page');
  });

  it('el switch de tema está en el menú de usuario, no en la barra superior', () => {
    montar('/dashboard');
    expect(screen.queryByRole('radiogroup', { name: 'Tema' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Menú de usuario' }));
    const menu = screen.getByRole('dialog', { name: 'Menú de usuario' });
    expect(within(menu).getByRole('radiogroup', { name: 'Tema' })).toBeInTheDocument();
    expect(within(menu).getByRole('button', { name: 'Cerrar sesión' })).toBeInTheDocument();
  });

  it('la barra inferior se esconde mientras se escribe en un campo', () => {
    montar('/dashboard');
    fireEvent.focusIn(screen.getByRole('textbox', { name: 'Monto' }));
    expect(barraInferior()).not.toBeInTheDocument();
    fireEvent.focusOut(screen.getByRole('textbox', { name: 'Monto' }));
    expect(barraInferior()).toBeInTheDocument();
  });

  it('con un toque en curso la barra vuelve después del clic, no debajo del dedo', () => {
    vi.useFakeTimers();
    try {
      montar('/dashboard');
      const campo = screen.getByRole('textbox', { name: 'Monto' });
      fireEvent.focusIn(campo);
      expect(barraInferior()).not.toBeInTheDocument();
      // El toque sobre un botón: pointerdown → blur del campo → pointerup → click.
      fireEvent.pointerDown(document.body);
      fireEvent.focusOut(campo);
      expect(barraInferior()).not.toBeInTheDocument();
      fireEvent.pointerUp(document.body);
      expect(barraInferior()).not.toBeInTheDocument();
      fireEvent.click(document.body);
      act(() => {
        vi.runAllTimers();
      });
      expect(barraInferior()).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('vuelve la barra inferior al cambiar de página aunque el campo no haya perdido el foco', async () => {
    const router = montar('/customers/new');
    fireEvent.focusIn(screen.getByRole('textbox', { name: 'Monto' }));
    expect(barraInferior()).not.toBeInTheDocument();
    await act(() => router.navigate('/customers'));
    expect(barraInferior()).toBeInTheDocument();
  });

  it.each(['/payments/new', '/loans/new', '/collector'])('%s no lleva barra inferior (tiene su propia barra abajo)', (ruta) => {
    montar(ruta);
    expect(barraInferior()).not.toBeInTheDocument();
  });

  it('el detalle de un préstamo no lleva barra inferior', () => {
    montar('/loans/9f1c');
    expect(barraInferior()).not.toBeInTheDocument();
  });

  it('la lista de préstamos y los vencidos sí llevan barra inferior', () => {
    montar('/loans');
    expect(barraInferior()).toBeInTheDocument();
    montar('/loans/overdue');
    expect(screen.getAllByRole('navigation', { name: 'Navegación inferior' }).length).toBeGreaterThan(0);
  });

  it('marca el layout para subir el asistente por encima de la barra inferior', () => {
    montar('/dashboard');
    expect(document.querySelector('[data-bottom-nav]')).toBeInTheDocument();
  });

  it('Más abre el menú completo', () => {
    montar('/dashboard');
    fireEvent.click(within(barraInferior()!).getByRole('link', { name: 'Más' }));
    expect(screen.getByRole('navigation', { name: 'Navegación principal' })).toBeVisible();
  });
});

describe('AppLayout en escritorio', () => {
  it('el switch de tema va en la barra superior y no hay barra inferior', () => {
    montar('/customers');
    expect(within(screen.getByRole('banner')).getByRole('radiogroup', { name: 'Tema' })).toBeInTheDocument();
    expect(barraInferior()).not.toBeInTheDocument();
    expect(document.querySelector('[data-bottom-nav]')).not.toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Navegación principal' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Clientes' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('contador de comprobantes con problemas', () => {
  it('con permiso de facturación y 3 pendientes se ve junto a Pendientes e-CF con etiqueta accesible', async () => {
    auth.user.permissions = ['billing.view'];
    getPendientesContador.mockResolvedValue({ total: 3 });
    montar('/dashboard');
    // El grupo Facturación está plegado: el contador sale en su cabecera.
    const grupo = await screen.findByRole('button', { name: /Facturación/ });
    expect(await within(grupo).findByText('3 comprobantes con problemas')).toBeInTheDocument();
    fireEvent.click(grupo);
    const enlace = screen.getByRole('link', { name: /Pendientes e-CF/ });
    expect(within(enlace).getByText('3 comprobantes con problemas')).toBeInTheDocument();
    expect(enlace).toHaveAttribute('href', '/billing/pendientes');
  });

  it('un solo pendiente dice «1 comprobante con problemas»', async () => {
    auth.user.permissions = ['billing.view'];
    getPendientesContador.mockResolvedValue({ total: 1 });
    montar('/dashboard');
    expect(await screen.findByText('1 comprobante con problemas')).toBeInTheDocument();
  });

  it('con 0 no se muestra', async () => {
    auth.user.permissions = ['billing.view'];
    montar('/dashboard');
    await waitFor(() => expect(getPendientesContador).toHaveBeenCalled());
    expect(screen.queryByText(/con problemas/)).not.toBeInTheDocument();
  });

  it('sin permiso de facturación no se pide el contador', async () => {
    auth.user.permissions = ['customers.view'];
    getPendientesContador.mockResolvedValue({ total: 3 });
    montar('/dashboard');
    await act(async () => {});
    expect(getPendientesContador).not.toHaveBeenCalled();
    expect(screen.queryByText(/con problemas/)).not.toBeInTheDocument();
  });

  it('en móvil el contador sale en Más, con etiqueta accesible', async () => {
    movil = true;
    auth.user.permissions = ['billing.view'];
    getPendientesContador.mockResolvedValue({ total: 3 });
    montar('/dashboard');
    const mas = await within(barraInferior()!).findByRole('link', { name: /Más/ });
    expect(await within(mas).findByText('3 comprobantes con problemas')).toBeInTheDocument();
  });
});

describe('páginas públicas', () => {
  it.each([
    ['/login', false],
    ['/login', true],
    ['/verify-email', false],
    ['/verify-email', true],
  ])('%s (móvil: %s) no pinta sidebar ni barra inferior', (ruta, esMovil) => {
    movil = esMovil;
    auth.isAuthenticated = false;
    montar(ruta);
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
  });
});

describe('asistente IA', () => {
  it('se muestra con ai.access', () => {
    montar('/dashboard');
    expect(screen.getByTestId('ai-bubble')).toBeInTheDocument();
  });

  it('no se muestra sin ai.access', () => {
    auth.user.permissions = ['customers.view', 'loans.view'];
    montar('/dashboard');
    expect(screen.queryByTestId('ai-bubble')).not.toBeInTheDocument();
  });
});

describe('sinBarraInferior', () => {
  it.each([
    ['/payments/new', true],
    ['/loans/new', true],
    ['/collector', true],
    ['/loans/9f1c', true],
    ['/loans/9f1c/', true],
    ['/loans', false],
    ['/loans/', false],
    ['/loans/overdue', false],
    ['/loans/overdue/', false],
    ['/loans/9f1c/edit', false],
    ['/customers/9f1c', false],
    ['/dashboard', false],
  ])('%s → %s', (ruta, esperado) => {
    expect(sinBarraInferior(ruta)).toBe(esperado);
  });
});
