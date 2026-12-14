import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RouteError, { esChunkPerdido, recargarUnaVez } from './route-error';

const reload = vi.fn();

beforeEach(() => {
  reload.mockReset();
  window.sessionStorage.clear();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
});

function mostrar(error: Error) {
  const router = createMemoryRouter([
    { path: '/', errorElement: <RouteError />, lazy: async () => { throw error; } },
  ]);
  return render(<RouterProvider router={router} />);
}

describe('pantalla de error de las rutas', () => {
  it('reconoce el chunk perdido de Chrome, Safari y Firefox, y no otros errores', () => {
    expect(esChunkPerdido(new TypeError('Failed to fetch dynamically imported module: https://x/assets/page-BXsrOGL4.js'))).toBe(true);
    expect(esChunkPerdido(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(esChunkPerdido(new TypeError('error loading dynamically imported module'))).toBe(true);
    expect(esChunkPerdido(new Error('Cannot read properties of undefined'))).toBe(false);
  });

  it('un chunk perdido recarga la página una sola vez', async () => {
    mostrar(new TypeError('Failed to fetch dynamically imported module: https://x/assets/page-1.js'));
    expect(await screen.findByText('Hay una versión nueva de CrediFlux')).toBeInTheDocument();
    expect(reload).toHaveBeenCalledTimes(1);
    // Si tras recargar vuelve a fallar enseguida, no entra en bucle.
    expect(recargarUnaVez()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('otro error no recarga solo: muestra la pantalla con el botón', async () => {
    mostrar(new Error('boom'));
    expect(await screen.findByText('Algo salió mal en esta pantalla')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Recargar' })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    expect(screen.queryByText(/boom|Hey developer/)).not.toBeInTheDocument();
  });
});
