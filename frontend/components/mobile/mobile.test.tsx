import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { MBar, MChip, MChips, MRow, MSeg, MSection, MSticky } from './index';

function conRouter(ui: React.ReactNode) {
  const router = createMemoryRouter([{ path: '*', element: ui }]);
  return render(<RouterProvider router={router} />);
}

describe('piezas móviles', () => {
  it('MSticky marca el body y lo limpia al desmontar', () => {
    const { unmount } = render(<MSticky>Acción</MSticky>);
    expect(document.body.dataset.mSticky).toBe('1');
    unmount();
    expect(document.body.dataset.mSticky).toBeUndefined();
  });

  it('MRow con href es un enlace y trunca el título', () => {
    conRouter(<MRow href="/customers/1" titulo="Ana María Ramírez" detalle="001-5678901-4" />);
    const enlace = screen.getByRole('link');
    expect(enlace).toHaveAttribute('href', '/customers/1');
    expect(screen.getByText('Ana María Ramírez').className).toContain('truncate');
  });

  it('MSeg es un radiogroup y avisa el cambio', () => {
    const onChange = vi.fn();
    render(
      <MSeg
        label="Método"
        valor="efectivo"
        onChange={onChange}
        opciones={[
          { valor: 'efectivo', label: 'Efectivo' },
          { valor: 'cheque', label: 'Cheque' },
        ]}
      />
    );
    expect(screen.getByRole('radiogroup', { name: 'Método' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Cheque' }));
    expect(onChange).toHaveBeenCalledWith('cheque');
  });

  it('MBar recorta el porcentaje', () => {
    const { container, rerender } = render(<MBar pct={140} />);
    expect((container.querySelector('i') as HTMLElement).style.width).toBe('100%');
    rerender(<MBar pct={-5} />);
    expect((container.querySelector('i') as HTMLElement).style.width).toBe('0%');
  });

  it('MChip activo lleva aria-selected', () => {
    render(
      <MChips label="Filtro">
        <MChip activo onClick={() => {}}>Todos</MChip>
        <MChip onClick={() => {}}>Activos</MChip>
      </MChips>
    );
    expect(screen.getByRole('tab', { name: /Todos/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Activos/ })).toHaveAttribute('aria-selected', 'false');
  });

  it('MSection pinta la acción como enlace dentro de .m-sec__t (regla de 44 px)', () => {
    conRouter(<MSection titulo="Por cobrar hoy" accion={{ label: 'Mesa', href: '/collections' }}>x</MSection>);
    const enlace = screen.getByRole('link', { name: 'Mesa' });
    expect(enlace).toHaveAttribute('href', '/collections');
    expect(enlace.parentElement).toHaveClass('m-sec__t');
  });
});
