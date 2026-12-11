import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendienteCobro, PendienteFactura, PendientesEcf } from '@/types/billing';

const getPendientes = vi.fn();
const reintentarComprobante = vi.fn();
const reemitirComprobante = vi.fn();
const generarComprobanteDeCobro = vi.fn();
const cancelarComprobante = vi.fn();
vi.mock('@/lib/api/billing', () => ({
  billingAPI: {
    getPendientes: (...a: unknown[]) => getPendientes(...a),
    reintentarComprobante: (...a: unknown[]) => reintentarComprobante(...a),
    reemitirComprobante: (...a: unknown[]) => reemitirComprobante(...a),
    generarComprobanteDeCobro: (...a: unknown[]) => generarComprobanteDeCobro(...a),
    cancelarComprobante: (...a: unknown[]) => cancelarComprobante(...a),
  },
}));

const permisos = vi.hoisted(() => ({ negar: new Set<string>() }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !permisos.negar.has(code) }));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

import PendientesEcfPage from '@/app/billing/pendientes/page';

const factura = (over: Partial<PendienteFactura>): PendienteFactura => ({
  id: 'i-1',
  encf_number: 'E320000000001',
  ecf_type: '32',
  origin: 'cobro',
  status: 'queued',
  total: '1500.00',
  total_currency: 'DOP',
  emit_attempts: 0,
  next_attempt_at: '2026-12-11T15:30:00Z',
  last_error: '',
  payment: { id: 'p-1', payment_number: 'PAG-0001' },
  loan: { id: 'l-1', numero: 'LN-2026-0001' },
  customer: { id: 'c-1', nombre: 'Ana Pérez' },
  ...over,
});

const cobro = (over: Partial<PendienteCobro>): PendienteCobro => ({
  id: 'p-9',
  payment_number: 'PAG-0009',
  payment_date: '2026-12-08',
  facturable: '420.50',
  moneda: 'DOP',
  motivo: 'sin_comprobante',
  borrador: null,
  ...over,
});

const DATOS: PendientesEcf = {
  por_emitir: [factura({ id: 'i-10', encf_number: 'E320000000010', payment: { id: 'p-10', payment_number: 'PAG-0010' } })],
  con_problemas: [
    factura({ id: 'i-2', encf_number: 'E320000000002', status: 'queued', emit_attempts: 5, last_error: 'Sin conexión con la DGII', total: '900.00',
      payment: { id: 'p-2', payment_number: 'PAG-0002' }, customer: { id: 'c-2', nombre: 'Luis Gómez' } }),
    factura({ id: 'i-3', encf_number: 'E320000000003', status: 'rejected', emit_attempts: 1, last_error: 'RNC del comprador inválido', total: '3000.00',
      payment: { id: 'p-3', payment_number: 'PAG-0003' }, customer: { id: 'c-3', nombre: 'María Soto' } }),
    factura({ id: 'i-4', encf_number: 'E340000000004', ecf_type: '34', origin: 'reverso', status: 'rejected', last_error: 'Nota rechazada', total: '200.00',
      payment: { id: 'p-4', payment_number: 'PAG-0004' }, customer: { id: 'c-4', nombre: 'Pedro Núñez' } }),
  ],
  sin_comprobante: [
    cobro({ id: 'p-9', payment_number: 'PAG-0009', facturable: '420.50' }),
    cobro({ id: 'p-8', payment_number: 'PAG-0008', payment_date: '2026-12-09', facturable: '100.00', moneda: 'USD', motivo: 'otra_moneda' }),
  ],
  total: 5,
};

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/billing/pendientes', element: <PendientesEcfPage /> }], { initialEntries: ['/billing/pendientes'] });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return qc;
}

const tabla = (nombre: string) => screen.getByRole('table', { name: nombre });
const fila = (t: HTMLElement, texto: string) => within(t).getByText(texto).closest('tr') as HTMLElement;
/** Números de cobro de la columna Cobro, en el orden visible. */
const cobros = (t: HTMLElement) =>
  within(t)
    .getAllByRole('row')
    .slice(1)
    .map((r) => within(r).getAllByRole('cell')[1].textContent);

beforeEach(() => {
  vi.clearAllMocks();
  permisos.negar = new Set();
  getPendientes.mockResolvedValue(DATOS);
  reintentarComprobante.mockResolvedValue(factura({}));
  reemitirComprobante.mockResolvedValue(factura({}));
  generarComprobanteDeCobro.mockResolvedValue(factura({}));
  cancelarComprobante.mockResolvedValue(factura({ status: 'cancelled' }));
});

describe('/billing/pendientes', () => {
  it('pinta las tres tablas con sus filas y montos en la moneda del comprobante o cobro', async () => {
    montar();
    expect(await screen.findByText('Sin conexión con la DGII')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pendientes de e-CF' })).toBeInTheDocument();

    const problemas = tabla('Con problemas');
    expect(within(problemas).getAllByRole('row')).toHaveLength(4);
    expect(within(fila(problemas, 'E320000000002')).getByText('RD$ 900.00')).toBeInTheDocument();
    expect(within(fila(problemas, 'E320000000002')).getByText('5')).toBeInTheDocument();
    expect(within(fila(problemas, 'E320000000002')).getByText('Luis Gómez')).toBeInTheDocument();

    const sin = tabla('Cobros sin comprobante');
    expect(within(fila(sin, 'PAG-0009')).getByText('RD$ 420.50')).toBeInTheDocument();
    expect(within(fila(sin, 'PAG-0008')).getByText('US$ 100.00')).toBeInTheDocument();

    const emitir = tabla('Por emitir');
    expect(within(fila(emitir, 'E320000000010')).getByText(/dic 2026/)).toBeInTheDocument();
    expect(within(emitir).getByRole('columnheader', { name: /Próximo envío/ })).toBeInTheDocument();
  });

  it('Reintentar llama al endpoint e invalida la consulta de pendientes', async () => {
    const user = userEvent.setup();
    const qc = montar();
    const invalidar = vi.spyOn(qc, 'invalidateQueries');
    await screen.findByText('Sin conexión con la DGII');
    await user.click(within(fila(tabla('Con problemas'), 'E320000000002')).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(reintentarComprobante).toHaveBeenCalledWith('i-2'));
    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ['billing', 'pendientes'] }));
    await waitFor(() => expect(getPendientes).toHaveBeenCalledTimes(2));
    expect(toast.success).toHaveBeenCalled();
  });

  it('un rechazado ofrece Reemitir y no Reintentar; también el reverso rechazado', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('RNC del comprador inválido');
    const problemas = tabla('Con problemas');
    const rechazado = fila(problemas, 'E320000000003');
    expect(within(rechazado).queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument();
    expect(within(fila(problemas, 'E340000000004')).getByRole('button', { name: 'Reemitir' })).toBeInTheDocument();
    // La fila en cola sí reintenta y no reemite.
    expect(within(fila(problemas, 'E320000000002')).queryByRole('button', { name: 'Reemitir' })).not.toBeInTheDocument();

    await user.click(within(rechazado).getByRole('button', { name: 'Reemitir' }));
    await waitFor(() => expect(reemitirComprobante).toHaveBeenCalledWith('i-3'));
  });

  it('un cobro sin comprobante genera el comprobante; el de otra moneda enlaza «Emitir a mano» con el cobro', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('PAG-0009');
    const sin = tabla('Cobros sin comprobante');
    const otraMoneda = fila(sin, 'PAG-0008');
    expect(within(otraMoneda).queryByRole('button')).not.toBeInTheDocument();
    expect(within(otraMoneda).getByRole('link', { name: 'Emitir a mano' })).toHaveAttribute('href', '/billing/new?payment=p-8');

    await user.click(within(fila(sin, 'PAG-0009')).getByRole('button', { name: 'Generar comprobante' }));
    await waitFor(() => expect(generarComprobanteDeCobro).toHaveBeenCalledWith('p-9'));
  });

  it('sin billing.create «Emitir a mano» es solo texto', async () => {
    permisos.negar = new Set(['billing.create']);
    montar();
    await screen.findByText('PAG-0008');
    const otraMoneda = fila(tabla('Cobros sin comprobante'), 'PAG-0008');
    expect(within(otraMoneda).queryByRole('link', { name: 'Emitir a mano' })).not.toBeInTheDocument();
    expect(within(otraMoneda).getByText('Emitir a mano')).toBeInTheDocument();
  });

  it('Reemitir sin objeto (200 con message) muestra el aviso del backend y refresca la lista', async () => {
    const user = userEvent.setup();
    reemitirComprobante.mockResolvedValueOnce({
      ...factura({ id: 'i-3', status: 'cancelled' }),
      message: 'El cobro fue revertido: el comprobante rechazado se canceló y no hace falta reemitirlo.',
    });
    const qc = montar();
    const invalidar = vi.spyOn(qc, 'invalidateQueries');
    await screen.findByText('RNC del comprador inválido');
    await user.click(within(fila(tabla('Con problemas'), 'E320000000003')).getByRole('button', { name: 'Reemitir' }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('El cobro fue revertido: el comprobante rechazado se canceló y no hace falta reemitirlo.'),
    );
    expect(toast.success).not.toHaveBeenCalledWith('Se creó un comprobante nuevo en cola.');
    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ['billing', 'pendientes'] }));
  });

  it.each([400, 404])('un %s de una acción también refresca la lista (la fila puede estar vieja)', async (codigo) => {
    const user = userEvent.setup();
    reintentarComprobante.mockRejectedValueOnce({ response: { status: codigo, data: { error: 'Solo se puede reintentar un comprobante en cola.' } } });
    const qc = montar();
    const invalidar = vi.spyOn(qc, 'invalidateQueries');
    await screen.findByText('Sin conexión con la DGII');
    await user.click(within(fila(tabla('Con problemas'), 'E320000000002')).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ['billing', 'pendientes'] }));
  });

  it('un 400 de generar-de-cobro muestra el mensaje del backend; otros fallos, un texto fijo', async () => {
    const user = userEvent.setup();
    generarComprobanteDeCobro.mockRejectedValueOnce({
      response: { status: 400, data: { error: 'El cobro ya tiene un comprobante que no es el automático (hecho a mano).', code: 'ya_facturado' } },
    });
    montar();
    await screen.findByText('PAG-0009');
    const boton = () => within(fila(tabla('Cobros sin comprobante'), 'PAG-0009')).getByRole('button', { name: 'Generar comprobante' });
    await user.click(boton());
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('El cobro ya tiene un comprobante que no es el automático (hecho a mano).'),
    );

    generarComprobanteDeCobro.mockRejectedValueOnce({ response: { status: 500, data: '<html>Traceback</html>' } });
    await user.click(boton());
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('No se pudo generar el comprobante.'));
  });

  it('ordenar por cabecera cambia el orden de las filas', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('Sin conexión con la DGII');
    const problemas = tabla('Con problemas');
    expect(cobros(problemas)).toEqual(['PAG-0002', 'PAG-0003', 'PAG-0004']);
    await user.click(within(problemas).getByRole('button', { name: 'Total' }));
    expect(cobros(problemas)).toEqual(['PAG-0004', 'PAG-0002', 'PAG-0003']); // 200, 900, 3000
    await user.click(within(problemas).getByRole('button', { name: 'Total' }));
    expect(cobros(problemas)).toEqual(['PAG-0003', 'PAG-0002', 'PAG-0004']);
  });

  it('cada tabla tiene su estado vacío', async () => {
    getPendientes.mockResolvedValue({ por_emitir: [], con_problemas: [], sin_comprobante: [], total: 0 });
    montar();
    expect(await screen.findByText('No hay comprobantes con problemas.')).toBeInTheDocument();
    expect(screen.getByText('Todos los cobros tienen su comprobante.')).toBeInTheDocument();
    expect(screen.getByText('No hay comprobantes en cola.')).toBeInTheDocument();
  });

  it('sin billing.submit ni billing.create no hay botones de acción', async () => {
    permisos.negar = new Set(['billing.submit', 'billing.create']);
    montar();
    await screen.findByText('Sin conexión con la DGII');
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reemitir' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Generar comprobante' })).not.toBeInTheDocument();
  });

  it('un fallo al cargar muestra el error con reintento', async () => {
    getPendientes.mockRejectedValue({ response: { status: 500, data: 'x' } });
    montar();
    expect(await screen.findByText('No se pudieron cargar los pendientes')).toBeInTheDocument();
  });

  it('Cancelar un comprobante sin intentos pide solo confirmar y no manda motivo', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('Sin conexión con la DGII');
    await user.click(within(fila(tabla('Por emitir'), 'E320000000010')).getByRole('button', { name: 'Cancelar' }));
    const dialogo = await screen.findByRole('alertdialog', { name: '¿Cancelar este comprobante?' });
    expect(within(dialogo).getByText(/Todavía no se ha enviado/)).toBeInTheDocument();
    expect(within(dialogo).queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(within(dialogo).getByRole('button', { name: 'Cancelar comprobante' }));
    await waitFor(() => expect(cancelarComprobante).toHaveBeenCalledWith('i-10', {}));
    await waitFor(() => expect(getPendientes).toHaveBeenCalledTimes(2));
    expect(toast.success).toHaveBeenCalledWith('Comprobante cancelado.');
  });

  it('Cancelar uno con intentos avisa del duplicado y exige el motivo antes de confirmar', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('Sin conexión con la DGII');
    await user.click(within(fila(tabla('Con problemas'), 'E320000000002')).getByRole('button', { name: 'Cancelar' }));
    const dialogo = await screen.findByRole('alertdialog');
    expect(within(dialogo).getByText(/puede existir en NexConnect/)).toBeInTheDocument();
    expect(within(dialogo).getByText('Luis Gómez · RD$ 900.00')).toBeInTheDocument();
    const confirmar = within(dialogo).getByRole('button', { name: 'Cancelar comprobante' });
    expect(confirmar).toBeDisabled();
    await user.type(within(dialogo).getByRole('textbox'), '  No existe en NexFacturas ');
    expect(confirmar).toBeEnabled();
    await user.click(confirmar);
    await waitFor(() =>
      expect(cancelarComprobante).toHaveBeenCalledWith('i-2', { confirmar: true, motivo: 'No existe en NexFacturas' }),
    );
  });

  it('«Volver» cierra el diálogo sin cancelar nada y un rechazado no ofrece Cancelar', async () => {
    const user = userEvent.setup();
    montar();
    await screen.findByText('Sin conexión con la DGII');
    const problemas = tabla('Con problemas');
    expect(within(fila(problemas, 'E320000000003')).queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument();
    await user.click(within(fila(problemas, 'E320000000002')).getByRole('button', { name: 'Cancelar' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Volver' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(cancelarComprobante).not.toHaveBeenCalled();
  });

  it('un 409 al cancelar muestra el mensaje del backend', async () => {
    const user = userEvent.setup();
    cancelarComprobante.mockRejectedValue({ response: { status: 409, data: { error: 'El comprobante se está enviando ahora mismo; inténtalo de nuevo en un momento.' } } });
    montar();
    await screen.findByText('Sin conexión con la DGII');
    await user.click(within(fila(tabla('Por emitir'), 'E320000000010')).getByRole('button', { name: 'Cancelar' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancelar comprobante' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('El comprobante se está enviando ahora mismo; inténtalo de nuevo en un momento.'));
  });

  it('sin billing.submit no hay Cancelar en ninguna tabla', async () => {
    permisos.negar = new Set(['billing.submit']);
    montar();
    await screen.findByText('Sin conexión con la DGII');
    expect(screen.queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument();
  });

  it('un cobro con borrador a mano ofrece «Abrir borrador» en vez de generar o emitir otro', async () => {
    getPendientes.mockResolvedValue({
      ...DATOS,
      sin_comprobante: [
        cobro({ id: 'p-9', payment_number: 'PAG-0009', borrador: 'inv-77' }),
        cobro({ id: 'p-8', payment_number: 'PAG-0008', moneda: 'USD', motivo: 'otra_moneda', borrador: 'inv-78' }),
      ],
    });
    montar();
    await screen.findByText('Sin conexión con la DGII');
    const sin = tabla('Cobros sin comprobante');
    expect(within(fila(sin, 'PAG-0009')).getByRole('link', { name: 'Abrir borrador' })).toHaveAttribute('href', '/billing/inv-77');
    expect(within(fila(sin, 'PAG-0008')).getByRole('link', { name: 'Abrir borrador' })).toHaveAttribute('href', '/billing/inv-78');
    expect(within(sin).queryByRole('button', { name: 'Generar comprobante' })).not.toBeInTheDocument();
    expect(within(sin).queryByRole('link', { name: 'Emitir a mano' })).not.toBeInTheDocument();
  });
});
