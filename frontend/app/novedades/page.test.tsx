import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { NOVEDADES, fechaLarga, porVersion } from '@/lib/novedades';
import NovedadesPage from './page';

describe('/novedades', () => {
  it('agrupa por versión con su fecha y enseña cada entrada sin enlaces', () => {
    render(<NovedadesPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Novedades' })).toBeInTheDocument();
    const grupos = porVersion(NOVEDADES);
    for (const g of grupos) {
      const seccion = screen.getByRole('region', { name: `Versión ${g.version}` });
      expect(within(seccion).getByText(fechaLarga(g.fecha))).toBeInTheDocument();
      expect(within(seccion).getAllByRole('listitem')).toHaveLength(g.entradas.length);
    }
    expect(screen.queryAllByRole('link')).toEqual([]);
  });

  it('filtra por tipo y vuelve a todo', async () => {
    const user = userEvent.setup();
    render(<NovedadesPage />);
    const todo = screen.getByRole('button', { name: new RegExp(`^Todo\\s*${NOVEDADES.length}$`) });
    expect(todo).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: /^Corregido/ }));
    const corregidas = NOVEDADES.filter((n) => n.tipo === 'corregido');
    if (corregidas.length) {
      expect(screen.getAllByRole('listitem')).toHaveLength(corregidas.length);
    } else {
      expect(screen.getByRole('status')).toHaveTextContent('Nada de este tipo todavía');
    }

    await user.click(screen.getByRole('button', { name: /^Nuevo/ }));
    expect(screen.getAllByRole('listitem')).toHaveLength(NOVEDADES.filter((n) => n.tipo === 'nuevo').length);

    await user.click(todo);
    expect(screen.getAllByRole('listitem')).toHaveLength(NOVEDADES.length);
  });
});
