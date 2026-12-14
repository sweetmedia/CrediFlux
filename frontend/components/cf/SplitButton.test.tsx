import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SplitButton } from './SplitButton';

function montar() {
  const onClick = vi.fn();
  const onTicket = vi.fn();
  render(
    <div>
      <SplitButton onClick={onClick} menuLabel="Formato" options={[{ label: 'Ticket', onSelect: onTicket }]}>
        Imprimir
      </SplitButton>
      <button type="button">Afuera</button>
    </div>,
  );
  return { onClick, onTicket };
}

describe('SplitButton', () => {
  it('el clic en el cuerpo hace la acción por defecto', async () => {
    const { onClick } = montar();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Imprimir' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('Escape cierra y devuelve el foco a la flecha', async () => {
    const u = userEvent.setup();
    montar();
    const flecha = screen.getByRole('button', { name: 'Formato' });
    await u.click(flecha);
    expect(flecha).toHaveAttribute('aria-expanded', 'true');
    await u.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'Ticket' })).not.toBeInTheDocument();
    expect(flecha).toHaveFocus();
    expect(flecha).toHaveAttribute('aria-expanded', 'false');
  });

  it('elegir una opción la ejecuta, cierra y devuelve el foco a la flecha', async () => {
    const u = userEvent.setup();
    const { onTicket } = montar();
    const flecha = screen.getByRole('button', { name: 'Formato' });
    await u.click(flecha);
    await u.click(screen.getByRole('button', { name: 'Ticket' }));
    expect(onTicket).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Ticket' })).not.toBeInTheDocument();
    expect(flecha).toHaveFocus();
  });

  it('al sacar el foco del componente (Tab) se cierra', async () => {
    const u = userEvent.setup();
    montar();
    await u.click(screen.getByRole('button', { name: 'Formato' }));
    await u.tab(); // a «Ticket»
    expect(screen.getByRole('button', { name: 'Ticket' })).toHaveFocus();
    await u.tab(); // fuera
    expect(screen.getByRole('button', { name: 'Afuera' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Ticket' })).not.toBeInTheDocument();
  });
});
