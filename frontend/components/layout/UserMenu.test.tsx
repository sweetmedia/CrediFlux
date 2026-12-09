import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { first_name: 'Ana', last_name: 'Pérez', full_name: 'Ana Pérez', role: 'viewer' }, logout: vi.fn() }),
}));

import { UserMenu } from './UserMenu';

function montar() {
  const router = createMemoryRouter(
    [
      { path: '/dashboard', element: <UserMenu /> },
      { path: '/settings/profile', element: <h1>Perfil</h1> },
      { path: '/settings/security', element: <h1>Seguridad</h1> },
      { path: '/novedades', element: <h1>Novedades</h1> },
    ],
    { initialEntries: ['/dashboard'] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('UserMenu', () => {
  it('tiene «Mi perfil» y «Seguridad», que llevan a sus páginas', async () => {
    const user = userEvent.setup();
    const router = montar();
    await user.click(screen.getByRole('button', { name: 'Menú de usuario' }));
    expect(screen.getByRole('link', { name: 'Mi perfil' })).toHaveAttribute('href', '/settings/profile');
    expect(screen.getByRole('link', { name: 'Seguridad' })).toHaveAttribute('href', '/settings/security');
    await user.click(screen.getByRole('link', { name: 'Seguridad' }));
    expect(router.state.location.pathname).toBe('/settings/security');
  });

  it('tiene «Novedades», sin permiso, que lleva a /novedades y cierra el menú', async () => {
    const user = userEvent.setup();
    const router = montar();
    await user.click(screen.getByRole('button', { name: 'Menú de usuario' }));
    await user.click(screen.getByRole('link', { name: 'Novedades' }));
    expect(router.state.location.pathname).toBe('/novedades');
    expect(screen.queryByRole('dialog', { name: 'Menú de usuario' })).not.toBeInTheDocument();
  });
});
