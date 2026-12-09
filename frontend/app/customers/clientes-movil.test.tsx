import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { CustomerListItem } from '@/lib/api/customers';
import ClientesMovil from './ClientesMovil';

vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));

const base: CustomerListItem = {
  id: 'c-1', customer_id: 'CL-0001', first_name: 'Ana', last_name: 'Pérez', full_name: 'Ana Pérez', nickname: 'Anita',
  id_type: 'cedula', id_number: '00112345678', status: 'active', total_loans: 2, active_loans: 1, total_balance: { DOP: '52000.00' },
  last_payment_date: null, in_arrears: false, days_in_arrears: 0, created_at: '2026-01-01',
};

function montar(over: Partial<React.ComponentProps<typeof ClientesMovil>> = {}, filas: CustomerListItem[] = [base]) {
  const props = {
    filas, total: filas.length, busqueda: '', setBusqueda: vi.fn(), filtro: 'todos' as const, setFiltro: vi.fn(),
    conteos: { todos: 10, active: 8, mora: 2 }, orden: undefined, setOrden: vi.fn(), cargarMas: undefined, cargando: false,
    error: null, reintentar: vi.fn(), ...over,
  };
  const router = createMemoryRouter([{ path: '/customers', element: <ClientesMovil {...props} /> }], { initialEntries: ['/customers'] });
  render(<RouterProvider router={router} />);
  return props;
}

describe('Clientes móvil', () => {
  it('lleva cf-root para que el tema oscuro aplique', () => {
    montar();
    expect(screen.getByRole('main').closest('.cf-root')).not.toBeNull();
  });

  it('fila de cliente en mora muestra los días', () => {
    montar({}, [{ ...base, in_arrears: true, days_in_arrears: 26 }]);
    expect(screen.getByText('26 D')).toBeInTheDocument();
    expect(screen.queryByText('Al día')).not.toBeInTheDocument();
  });

  it('cliente al día con saldo lleva AL DÍA', () => {
    montar();
    expect(screen.getByText('Al día')).toBeInTheDocument();
    expect(screen.getByText('Ana Pérez «Anita»')).toBeInTheDocument();
  });

  it('cliente sin saldo no lleva chip', () => {
    montar({}, [{ ...base, total_balance: {}, active_loans: 0 }]);
    expect(screen.queryByText('Al día')).not.toBeInTheDocument();
    expect(screen.queryByText(/ D$/)).not.toBeInTheDocument();
  });

  it('nombre largo trunca y el monto queda entero', () => {
    const largo = 'N'.repeat(60);
    montar({}, [{ ...base, full_name: largo, nickname: '', total_balance: { DOP: '1234567.89' } }]);
    expect(screen.getByText(largo).className).toContain('truncate');
    expect(screen.getByText('RD$ 1,234,567.89')).toBeInTheDocument();
  });

  it('con dos monedas muestra un saldo por moneda', () => {
    montar({}, [{ ...base, total_balance: { DOP: '52000.00', USD: '500.00' } }]);
    expect(screen.getByText('RD$ 52,000.00 · US$ 500.00')).toBeInTheDocument();
  });

  it('ordenar por balance cambia el orden pedido', () => {
    const p = montar();
    fireEvent.click(screen.getByRole('button', { name: /Balance/ }));
    expect(p.setOrden).toHaveBeenCalledWith({ id: 'balance', desc: false });
  });

  it('chip En mora filtra y no hay Inactivos', () => {
    const p = montar();
    fireEvent.click(screen.getByRole('tab', { name: /En mora/ }));
    expect(p.setFiltro).toHaveBeenCalledWith('mora');
    expect(screen.queryByRole('tab', { name: /Inactivos/ })).not.toBeInTheDocument();
  });

  it('buscador, pie y Ver más', () => {
    const p = montar({ total: 45, cargarMas: vi.fn() });
    fireEvent.change(screen.getByPlaceholderText('Nombre, apodo, cédula o teléfono'), { target: { value: 'ana' } });
    expect(p.setBusqueda).toHaveBeenCalledWith('ana');
    expect(screen.getByText('1 de 45')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ver más' }));
    expect(p.cargarMas).toHaveBeenCalled();
  });

  it('Nuevo lleva a /customers/new', () => {
    montar();
    expect(screen.getByRole('link', { name: 'Nuevo' })).toHaveAttribute('href', '/customers/new');
  });
});
