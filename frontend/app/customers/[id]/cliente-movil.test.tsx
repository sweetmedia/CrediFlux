import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import ClienteMovil, { type ClienteMovilProps } from './ClienteMovil';
import { resumenCartera } from './resumen';
import type { CustomerLoan } from './tabs';

const prestamo: CustomerLoan = {
  id: 'l-1', currency: 'DOP', loan_number: 'LN-2025-0118', loan_type: 'personal', principal_amount: 60000, interest_rate: 2.5, interest_type: 'flat',
  term_months: 12, payment_frequency: 'monthly', payment_amount: 5000, outstanding_balance: 50000, total_paid: 10000, status: 'active',
  next_payment_date: '2099-05-15', is_overdue: false, days_overdue: 0, late_fees: 0, total_installments: 12, paid_installments: 2,
  in_arrears: false, created_at: '2025-01-10',
};

const cliente = {
  id: 'c-1', customer_id: 'C-0891', first_name: 'Ana María', last_name: 'Ramírez', full_name: 'Ana María Ramírez', nickname: 'Anita',
  id_type: 'cedula', id_number: '00156789014', phone: '809-555-0089', alternate_phone: '', email: '', address_line1: 'Calle Duarte #45',
  sector: 'Los Pepines', city: 'Santiago', employer_name: 'Grupo Ramos', occupation: 'contadora', credit_score: 742,
  status: 'active', created_at: '2025-01-10T12:00:00Z', updated_at: '2025-01-10T12:00:00Z',
} as unknown as ClienteMovilProps['customer'];

function montar(over: Partial<ClienteMovilProps> = {}) {
  const loans = over.loans ?? [prestamo];
  const props: ClienteMovilProps = {
    customer: cliente, loans, loansStatus: 'ok', onRetryLoans: vi.fn(), resumen: resumenCartera(loans),
    canEdit: true, canCreateLoan: true, canStatement: true, onEstadoCuenta: vi.fn(), ...over,
  };
  const router = createMemoryRouter([{ path: '/customers/:id', element: <ClienteMovil {...props} /> }], { initialEntries: ['/customers/c-1'] });
  render(<RouterProvider router={router} />);
  return props;
}

describe('Ficha del cliente móvil', () => {
  it('lleva cf-root para que el tema oscuro aplique', () => {
    montar();
    expect(screen.getByRole('main').closest('.cf-root')).not.toBeNull();
  });

  it('WhatsApp y Llamar usan el teléfono', () => {
    montar();
    expect(screen.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', 'https://wa.me/18095550089');
    expect(screen.getByRole('link', { name: 'Llamar' })).toHaveAttribute('href', 'tel:8095550089');
  });

  it('un teléfono de 11 dígitos con 1 no repite el 1', () => {
    montar({ customer: { ...cliente, phone: '+1 (809) 555-0089' } });
    expect(screen.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', 'https://wa.me/18095550089');
  });

  it('sin teléfono no hay botones de contacto', () => {
    montar({ customer: { ...cliente, phone: '', alternate_phone: '' } });
    expect(screen.queryByRole('link', { name: 'WhatsApp' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Llamar' })).not.toBeInTheDocument();
  });

  it('cuota vencida se ve como alerta', () => {
    const d = new Date(); d.setDate(d.getDate() - 55);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    montar({ loans: [{ ...prestamo, next_payment_date: iso }] });
    const nota = screen.getByText(/vencida hace 55 días/);
    expect(nota).toBeInTheDocument();
    expect(screen.getByText('5,000').className).toContain('m-kpi__n--alerta');
  });

  it('tarjeta del préstamo enlaza y muestra avance', () => {
    montar();
    const tarjeta = screen.getByRole('link', { name: /LN-2025-0118/ });
    expect(tarjeta).toHaveAttribute('href', '/loans/l-1');
    expect(screen.getByText('2 de 12 pagadas')).toBeInTheDocument();
    expect(screen.getByText('17%')).toBeInTheDocument();
    expect(screen.getByText(/Personal · 12 × RD\$ 5,000/)).toBeInTheDocument();
  });

  it('muestra score y la nota cuando no hay dato', () => {
    montar();
    expect(screen.getByText('742')).toBeInTheDocument();
    montar({ customer: { ...cliente, credit_score: null } as unknown as ClienteMovilProps['customer'] });
    expect(screen.getByText('sin score registrado')).toBeInTheDocument();
  });

  it('datos: celular, trabajo y dirección, con Editar', () => {
    montar();
    expect(screen.getByText('809-555-0089', { selector: '.m-dato__v' })).toBeInTheDocument();
    expect(screen.getByText('Grupo Ramos · contadora')).toBeInTheDocument();
    expect(screen.getByText('Calle Duarte #45, Los Pepines, Santiago')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Editar' })).toHaveAttribute('href', '/customers/c-1/edit');
  });

  it('es garante de sólo si hay', () => {
    montar();
    expect(screen.queryByText('Es garante de')).not.toBeInTheDocument();
    montar({ customer: { ...cliente, guarantor_of: [{ customer_id: 'c-2', customer_name: 'Juan Pérez', loan_id: 'l-9', loan_number: 'LN-2026-0142', status: 'active' }] } as ClienteMovilProps['customer'] });
    expect(screen.getByText('Es garante de')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Juan Pérez/ })).toHaveAttribute('href', '/loans/l-9');
  });

  it('Estado de cuenta llama al manejador y Nuevo préstamo enlaza', () => {
    const p = montar();
    fireEvent.click(screen.getByRole('button', { name: 'Estado de cuenta' }));
    expect(p.onEstadoCuenta).toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Nuevo préstamo' })).toHaveAttribute('href', '/loans/new?customer=c-1');
  });

  it('error de préstamos ofrece reintentar', () => {
    const p = montar({ loans: [], loansStatus: 'error' });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(p.onRetryLoans).toHaveBeenCalled();
  });

  it('«Debe» va por moneda cuando hay préstamos en RD$ y US$', () => {
    const loans = [prestamo, { ...prestamo, id: 'l-2', currency: 'USD', outstanding_balance: 800 }];
    montar({ loans, resumen: resumenCartera(loans) });
    expect(screen.getByText('Debe').parentElement).toHaveTextContent('RD$ 50,000 · US$ 800');
  });
});
