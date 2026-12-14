import { fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import PrestamoMovil, { type PrestamoDetalle, type PrestamoMovilProps } from './PrestamoMovil';
import type { Source } from '../../customers/[id]/use-source';

const cuota = (n: number, over: Record<string, unknown> = {}) => ({
  id: `s-${n}`, currency: 'DOP', loan: 'l-1', installment_number: n, due_date: `2099-0${n}-15`, total_amount: '5000.00', principal_amount: '4000.00',
  interest_amount: '1000.00', paid_amount: '0.00', paid_date: null, status: 'pending', balance: '5000.00', days_overdue: 0,
  late_fee_amount: '0.00', late_fee_paid: '0.00', late_fee_waived: '0.00', ...over,
});

const schedules = [
  cuota(1, { status: 'paid', paid_date: '2099-01-14', paid_amount: '5000.00', balance: '0.00' }),
  cuota(2),
  cuota(3),
] as unknown as PrestamoMovilProps['schedules'];

const activo = {
  currency: 'DOP', id: 'l-1', loan_number: 'LN-2025-0118', customer: 'c-1', customer_name: 'Ana María Ramírez', loan_type: 'personal',
  principal_amount: '12000.00', interest_rate: '2.50', interest_type: 'flat', term_months: 3, payment_frequency: 'monthly',
  payment_amount: '5000.00', outstanding_balance: '10000.00', total_paid: '5000.00', total_amount: '15000.00', total_interest: '3000.00',
  late_fees: '0.00', in_arrears: false, days_overdue: 0, status: 'active', application_date: '2099-01-01', disbursement_date: '2099-01-02',
  first_payment_date: '2099-01-15', maturity_date: '2099-03-15', contract: null, collaterals: [], loan_officer_name: 'Luis',
} as unknown as PrestamoDetalle;

const ok = <T,>(data: T): Source<T> => ({ status: 'ok', data, retry: vi.fn() });

const pagos = [
  { id: 'p-1', payment_number: 'PAG-1', payment_date: '2099-01-14', amount: 5000, principal_paid: 4000, payment_method: 'cash', status: 'completed', schedule: 's-1' },
  { id: 'p-2', payment_number: 'PAG-2', payment_date: '2099-01-20', amount: 100, principal_paid: 0, payment_method: 'bank_transfer', status: 'completed' },
] as unknown as never[];

function montar(over: Partial<PrestamoMovilProps> = {}) {
  const props: PrestamoMovilProps = {
    loan: activo, schedules, payments: ok(pagos), guarantors: ok([]), logs: ok([]), waivers: ok([]), cuotaDe: { 's-1': 1 },
    can: () => true, hayMora: false, firmadoCliente: true, accionError: null,
    onAccion: vi.fn(), onCondonar: vi.fn(), onAnular: vi.fn(), onEstadoCuenta: vi.fn(), ...over,
  };
  const router = createMemoryRouter([{ path: '/loans/:id', element: <PrestamoMovil {...props} /> }], { initialEntries: ['/loans/l-1'] });
  render(<RouterProvider router={router} />);
  return props;
}

describe('Préstamo móvil', () => {
  it('activo: barra fija con estado de cuenta y registrar pago', () => {
    const p = montar();
    expect(screen.getByRole('link', { name: 'Registrar pago' })).toHaveAttribute('href', '/payments/new?loan=l-1');
    fireEvent.click(screen.getByRole('button', { name: 'Estado de cuenta' }));
    expect(p.onEstadoCuenta).toHaveBeenCalled();
    expect(document.querySelector('.m-sticky')).toContainElement(screen.getByRole('link', { name: 'Registrar pago' }));
  });

  it('cabecera: cliente, balance de capital y avance', () => {
    montar();
    expect(screen.getByRole('link', { name: '‹ Ana María Ramírez' })).toHaveAttribute('href', '/customers/c-1');
    expect(screen.getByText(/Personal · desembolsado/i)).toBeInTheDocument();
    expect(screen.getByText('Balance de capital')).toBeInTheDocument();
    expect(screen.getByText('8,000')).toBeInTheDocument(); // 12,000 - 4,000 de principal_paid
    expect(screen.getByText(/de RD\$ 12,000 prestados · 1 de 3 cuotas/)).toBeInTheDocument();
  });

  it('balance de capital = principal - principal_paid de pagos completados (parcial y abono a capital)', () => {
    const mk = (id: string, principal_paid: number, status = 'completed') => ({ id, currency: 'DOP', payment_number: id, payment_date: '2099-01-14', amount: principal_paid, principal_paid, payment_method: 'cash', status });
    montar({ payments: ok([mk('a', 1500), mk('b', 3000), mk('c', 999, 'reversed')] as never) });
    expect(screen.getByText('7,500')).toBeInTheDocument(); // 12,000 - 1,500 - 3,000; el revertido no cuenta
  });

  it('sin pagos cargados el balance de capital es «—»', () => {
    montar({ payments: { status: 'denied', data: [], retry: vi.fn() } });
    expect(screen.queryByText('8,000')).not.toBeInTheDocument();
    expect(document.querySelector('.m-balance__v')).toHaveTextContent('—');
  });

  it('liquidado sin cuotas: barra con Volver al cliente', () => {
    montar({ loan: { ...activo, status: 'paid' } as PrestamoDetalle, schedules: [] });
    expect(document.querySelector('.m-sticky')).toContainElement(screen.getByRole('link', { name: 'Volver a Ana María Ramírez' }));
    expect(screen.getByRole('link', { name: 'Volver a Ana María Ramírez' })).toHaveAttribute('href', '/customers/c-1');
  });

  it('liquidado con cuotas: barra con Estado de cuenta', () => {
    montar({ loan: { ...activo, status: 'paid' } as PrestamoDetalle });
    expect(screen.getByRole('button', { name: 'Estado de cuenta' })).toBeInTheDocument();
  });

  it('aprobado sin desembolsar: barra con Desembolsar, sin Registrar pago', () => {
    const p = montar({ loan: { ...activo, status: 'approved', disbursement_date: undefined } as PrestamoDetalle, schedules: [] });
    expect(screen.queryByRole('link', { name: 'Registrar pago' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Desembolsar' }));
    expect(p.onAccion).toHaveBeenCalledWith('disburse');
  });

  it('aprobado sin firma del cliente: Desembolsar deshabilitado', () => {
    montar({ loan: { ...activo, status: 'approved' } as PrestamoDetalle, firmadoCliente: false });
    expect(screen.getByRole('button', { name: 'Desembolsar' })).toBeDisabled();
  });

  it('por aprobar: Aprobar y Rechazar', () => {
    const p = montar({ loan: { ...activo, status: 'pending' } as PrestamoDetalle, schedules: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }));
    expect(p.onAccion).toHaveBeenNthCalledWith(1, 'approve');
    expect(p.onAccion).toHaveBeenNthCalledWith(2, 'reject');
  });

  it('sin permiso de pagos no hay Registrar pago', () => {
    montar({ can: (c) => c !== 'payments.create' });
    expect(screen.queryByRole('link', { name: 'Registrar pago' })).not.toBeInTheDocument();
  });

  it('condonar mora sólo con mora y permiso', () => {
    const p = montar({ hayMora: true });
    fireEvent.click(screen.getByRole('button', { name: 'Condonar mora' }));
    expect(p.onCondonar).toHaveBeenCalled();
  });

  it('cuotas como filas con su estado', () => {
    montar({ schedules: [...schedules.slice(0, 2), cuota(3, { status: 'overdue', days_overdue: 12 }), cuota(4, { due_date: '2099-04-15' })] as never });
    const filas = screen.getAllByRole('listitem');
    expect(within(filas[0]).getByText('PAGADA')).toBeInTheDocument();
    expect(within(filas[0]).getByText(/pagada .*· Efectivo/)).toBeInTheDocument();
    expect(within(filas[1]).getByText('PRÓXIMA')).toBeInTheDocument();
    expect(within(filas[1]).getByText(/capital 4,000 · interés 1,000/)).toBeInTheDocument();
    expect(within(filas[2]).getByText('12 D')).toBeInTheDocument();
    expect(within(filas[3]).getByText('Programada')).toBeInTheDocument();
  });

  it('chips cambian de pestaña', () => {
    montar();
    expect(screen.getByRole('tab', { name: /^Cuotas/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: /^Pagos/ }));
    expect(screen.getByText('PAG-1')).toBeInTheDocument();
    expect(screen.getByText('PAG-2')).toBeInTheDocument();
    expect(screen.queryByText('PRÓXIMA')).not.toBeInTheDocument();
  });

  it('condiciones, totales y aprobación quedan debajo', () => {
    montar();
    expect(screen.getByRole('heading', { name: 'Condiciones' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Totales del préstamo' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Aprobación' })).toBeInTheDocument();
    expect(screen.getByText('Luis')).toBeInTheDocument();
  });

  it('muestra el error de la acción', () => {
    montar({ accionError: 'No se pudo desembolsar el préstamo.' });
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo desembolsar el préstamo.');
  });
});
