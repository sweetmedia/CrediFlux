import { act, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue } from './helpers';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));

import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { hasModule, resetModulesRefresh, useModules } from '@/lib/modules';

const refreshTenant = vi.fn();
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

function setAuth(over: Parameters<typeof authValue>[0] = {}) {
  auth.current = { ...authValue(over), refreshTenant };
}

beforeEach(() => {
  resetModulesRefresh();
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
  refreshTenant.mockReset().mockResolvedValue(undefined);
  setAuth();
});
afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
});

/** Deja correr las promesas pendientes (y sus `finally`). */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe('useModules / hasModule', () => {
  it('sin `modules` (sesión vieja) devuelve [loans] y pide refrescar el tenant una vez', async () => {
    setAuth({ modules: null });
    const { result, rerender } = renderHook(() => useModules());
    await settle();
    expect(result.current).toEqual(['loans']);
    rerender();
    await settle();
    expect(refreshTenant).toHaveBeenCalledTimes(1);
  });

  it('dos consumidores a la vez (menú y página) refrescan una sola vez', async () => {
    setAuth({ modules: null });
    renderHook(() => useModules());
    renderHook(() => useModules());
    await settle();
    expect(refreshTenant).toHaveBeenCalledTimes(1);
    // Otra página después, aún con el tenant sin `modules`: no vuelve a pedirlo.
    renderHook(() => useModules());
    await settle();
    expect(refreshTenant).toHaveBeenCalledTimes(1);
  });

  it('con `modules` los devuelve y no refresca', async () => {
    const { result } = renderHook(() => useModules());
    await settle();
    expect(result.current).toEqual(['loans', 'constructora']);
    expect(refreshTenant).not.toHaveBeenCalled();
  });

  it('un refresh que falla no deja rechazos sin manejar y sigue con [loans]', async () => {
    setAuth({ modules: null });
    refreshTenant.mockRejectedValue(new Error('red'));
    const { result } = renderHook(() => useModules());
    await settle();
    await settle();
    expect(result.current).toEqual(['loans']);
    expect(refreshTenant).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });

  it('hasModule mira el tenant; sin `modules` sólo vale loans', () => {
    expect(hasModule({ modules: ['loans', 'constructora'] }, 'constructora')).toBe(true);
    expect(hasModule({ modules: ['loans'] }, 'constructora')).toBe(false);
    expect(hasModule({}, 'loans')).toBe(true);
    expect(hasModule({}, 'constructora')).toBe(false);
    expect(hasModule(null, 'constructora')).toBe(false);
  });
});

function Hijo() {
  hijoMontado();
  return <p>contenido de la página</p>;
}
const hijoMontado = vi.fn();

function montar(permission = 'constructora.sales.view') {
  return render(
    <MemoryRouter>
      <ConstructoraPage permission={permission} eyebrow="Ventas" title="Ventas" description="Todas las ventas">
        <Hijo />
      </ConstructoraPage>
    </MemoryRouter>,
  );
}

describe('<ConstructoraPage> con sesión vieja (sin `modules`)', () => {
  it('mientras el refresh está pendiente muestra «Cargando», sin «No encontrado» ni hijos', async () => {
    setAuth({ modules: null, permissions: ['constructora.sales.view'] });
    let release!: () => void;
    refreshTenant.mockReturnValue(new Promise<void>((r) => { release = r; }));
    montar();
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('Cargando');
    expect(screen.queryByText('Esta página no existe')).not.toBeInTheDocument();
    expect(hijoMontado).not.toHaveBeenCalled();
    await act(async () => { release(); });
    await settle();
    // El refresh terminó sin traer `modules`: ahora sí se sabe, y es «No encontrado».
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText('Esta página no existe')).toBeInTheDocument();
    expect(hijoMontado).not.toHaveBeenCalled();
  });

  it('si el refresh falla, tras asentarse muestra «No encontrado»', async () => {
    setAuth({ modules: null, permissions: ['constructora.sales.view'] });
    refreshTenant.mockRejectedValue(new Error('red'));
    montar();
    await settle();
    await settle();
    expect(screen.getByText('Esta página no existe')).toBeInTheDocument();
    expect(unhandled).toEqual([]);
  });
});

describe('<ConstructoraPage>', () => {
  beforeEach(() => hijoMontado.mockReset());

  it('sin el módulo muestra «No encontrado» y no monta a los hijos', () => {
    setAuth({ modules: ['loans'], permissions: ['constructora.sales.view'] });
    montar();
    expect(screen.getByText('Esta página no existe')).toBeInTheDocument();
    expect(hijoMontado).not.toHaveBeenCalled();
    expect(screen.queryByText('contenido de la página')).not.toBeInTheDocument();
  });

  it('con el módulo pero sin permiso muestra el aviso y no redirige', () => {
    setAuth({ permissions: [] });
    montar();
    expect(screen.getByRole('alert')).toHaveTextContent('No tienes permiso para ver esta sección');
    expect(hijoMontado).not.toHaveBeenCalled();
  });

  it('con módulo y permiso pone el lienzo de la app (cf-root cf-screen), la cabecera y los hijos', () => {
    setAuth({ permissions: ['constructora.sales.view'] });
    const { container } = render(
      <MemoryRouter>
        <ConstructoraPage
          permission="constructora.sales.view"
          eyebrow="Constructora"
          title="Ventas"
          description="Todas las ventas"
          actions={<button>Nueva venta</button>}
        >
          <Hijo />
        </ConstructoraPage>
      </MemoryRouter>,
    );
    expect(container.querySelector('main.cf-root.cf-screen')).not.toBeNull();
    expect(container.querySelector('.cf-page-header')).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'Ventas' })).toBeInTheDocument();
    expect(screen.getByText('Todas las ventas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nueva venta' })).toBeInTheDocument();
    expect(screen.getByText('contenido de la página')).toBeInTheDocument();
  });

  it('el dueño del tenant ve la página aunque no liste permisos', () => {
    setAuth({ owner: true, permissions: [] });
    montar();
    expect(screen.getByText('contenido de la página')).toBeInTheDocument();
  });
});
