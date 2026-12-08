import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';

import SettingsGeneralPage from '@/app/settings/general/page';

function montar(entrada: string) {
  const destino = (texto: string) => <p>{texto}</p>;
  const router = createMemoryRouter(
    [
      { path: '/settings/general', element: <SettingsGeneralPage /> },
      { path: '/settings', element: destino('Índice') },
      { path: '/settings/profile', element: destino('Perfil') },
      { path: '/settings/security', element: destino('Seguridad') },
      { path: '/settings/organization', element: destino('Organización') },
      { path: '/settings/channels', element: destino('Canales') },
      { path: '/settings/appearance', element: destino('Apariencia') },
    ],
    { initialEntries: [entrada] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('/settings/general redirige a su página nueva', () => {
  it.each([
    ['#business', 'Organización', '/settings/organization'],
    ['#profile', 'Perfil', '/settings/profile'],
    ['#security', 'Seguridad', '/settings/security'],
    ['#email', 'Canales', '/settings/channels'],
    ['#notifications', 'Canales', '/settings/channels'],
    ['#appearance', 'Apariencia', '/settings/appearance'],
    ['', 'Índice', '/settings'],
    ['#otra-cosa', 'Índice', '/settings'],
    ['#constructor', 'Índice', '/settings'],
  ])('%s → %s', async (hash, texto, ruta) => {
    const router = montar(`/settings/general${hash}`);
    expect(await screen.findByText(texto)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(ruta);
    // Reemplaza: «atrás» no vuelve a la redirección.
    expect(router.state.historyAction).toBe('REPLACE');
  });
});
