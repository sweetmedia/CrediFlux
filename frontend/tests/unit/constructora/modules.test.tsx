import { render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue } from './helpers';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));

import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { hasModule, useModules } from '@/lib/modules';

const refreshTenant = vi.fn();

function setAuth(over: Parameters<typeof authValue>[0] = {}) {
  auth.current = { ...authValue(over), refreshTenant };
}

beforeEach(() => {
  refreshTenant.mockReset().mockResolvedValue(undefined);
  setAuth();
});

describe('useModules / hasModule', () => {
  it('sin `modules` (sesión vieja) devuelve [loans] y pide refrescar el tenant una vez', () => {
    setAuth({ modules: null });
    const { result, rerender } = renderHook(() => useModules());
    expect(result.current).toEqual(['loans']);
    rerender();
    expect(refreshTenant).toHaveBeenCalledTimes(1);
  });

  it('con `modules` los devuelve y no refresca', () => {
    const { result } = renderHook(() => useModules());
    expect(result.current).toEqual(['loans', 'constructora']);
    expect(refreshTenant).not.toHaveBeenCalled();
  });

  it('un refresh que falla no rompe la pantalla', async () => {
    setAuth({ modules: null });
    refreshTenant.mockRejectedValue(new Error('red'));
    const { result } = renderHook(() => useModules());
    await Promise.resolve();
    expect(result.current).toEqual(['loans']);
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

  it('con módulo y permiso pone el marco cf-root, la cabecera y los hijos', () => {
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
    expect(container.querySelector('div.cf-root')).not.toBeNull();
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
