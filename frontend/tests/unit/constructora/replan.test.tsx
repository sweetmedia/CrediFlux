process.env.TZ = 'America/Santo_Domingo';

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { canonItems, canonSale } from './fixtures';
import type { ConstructoraRules, PlanItem, PlanLine, ReplanPreview, SaleDetail } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/download', () => ({ openPdf: vi.fn(), downloadPdf: vi.fn(), downloadFile: vi.fn(), openFile: vi.fn() }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    getSale: vi.fn(), getRules: vi.fn(), replanPreview: vi.fn(), replan: vi.fn(), planRevisions: vi.fn(), sendBalance: vi.fn(),
    balancePdfUrl: (id: string, formato?: string) => `/api/constructora/sales/${id}/balance.pdf${formato ? `?formato=${formato}` : ''}`,
  },
}));

import ReplanPage from '@/app/constructora/sales/[id]/replan/page';
import { constructoraAPI } from '@/lib/api/constructora';
import { openPdf } from '@/lib/api/download';

const api = vi.mocked(constructoraAPI);
const EDIT = ['constructora.sales.view', 'constructora.sales.edit_plan'];
const axiosError = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } });
const RULES: ConstructoraRules = {
  accepted_currencies: ['USD', 'DOP'], allocate_oldest_first: true, rate_side: 'auto', show_rate_credit: true,
  cancel_requires_totp: false, replan_requires_reason: true, commission_pay_requires_totp: false,
  hold_days: 0, reminder_enabled: false, reminder_days: 3,
};

/** La venta canónica pero con tres pagos extra de 2,500.00 pendientes: falta 25,414.30 (35 cuotas + 7,500.00). */
function replanSale(over: Partial<SaleDetail> = {}): SaleDetail {
  const extras: PlanItem[] = [2026, 2027, 2028].map((y, n) => ({
    id: `extra-${y}`, kind: 'adicional', order: 3 + n, due_date: `${y}-11-30`, amount: '2500.00', paid_amount: '0.00', pending: '2500.00', status: 'pendiente',
  }));
  const items = [...canonItems().filter((i) => i.kind !== 'adicional'), ...extras];
  return canonSale({ items, pending_total: '25414.30', ...over });
}

/** Lo que devolvería el servidor para 3 × 300.00 y el resto: cuotas 6 a 8 de 300.00, 31 de 531.70 y la última de 531.60. */
function tramosPreview(): ReplanPreview {
  const dates = canonItems().filter((i) => i.kind === 'cuota' && i.status === 'pendiente').map((i) => i.due_date);
  const lines: PlanLine[] = dates.map((due_date, n) => ({
    kind: 'cuota', order: 100 + n, due_date, amount: n < 3 ? '300.00' : n === dates.length - 1 ? '531.60' : '531.70',
  }));
  return { pending_total: '25414.30', warnings: [], lines };
}

function show(opts: { sale?: SaleDetail; rules?: Partial<ConstructoraRules>; permissions?: string[]; preview?: ReplanPreview } = {}) {
  auth.current = authValue({ permissions: opts.permissions ?? [...EDIT, 'constructora.payments.create'] });
  api.getSale.mockResolvedValue(opts.sale ?? replanSale());
  api.getRules.mockResolvedValue({ ...RULES, ...opts.rules });
  api.planRevisions.mockResolvedValue([]);
  api.replanPreview.mockResolvedValue(opts.preview ?? tramosPreview());
  return renderWithQuery(
    <MemoryRouter initialEntries={['/constructora/sales/sale-42/replan']}>
      <Routes>
        <Route path="/constructora/sales/:id/replan" element={<ReplanPage />} />
        <Route path="/constructora/sales/:id" element={<div>detalle de la venta</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const loaded = () => screen.findByText('Falta del inicial');
const save = () => screen.getByRole('button', { name: 'Guardar plan nuevo' }) as HTMLButtonElement;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const canonTramos = () => { type('Meses del tramo 1', '3'); type('Cuota del tramo 1', '300.00'); };
const TRAMOS_BODY = { tramos: [{ count: 3, amount: '300.00' }, { count: 32, amount: null }] };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('reacomodo por tramos', () => {
  it('3 × 300.00 y el resto: pide la vista previa al servidor y muestra el antes y después', async () => {
    show();
    await loaded();
    expect(screen.getByText('Falta del inicial').parentElement).toHaveTextContent('25,414.30');
    canonTramos();
    await waitFor(() => expect(api.replanPreview).toHaveBeenCalledWith('sale-42', TRAMOS_BODY));
    const compare = await screen.findByRole('table', { name: 'Antes y después' });
    await waitFor(() => expect(within(compare).getByText(/31 × US\$ 531\.70/)).toBeInTheDocument());
    expect(within(compare).getByText(/Cuota 40 · US\$ 531\.60/)).toBeInTheDocument();
    expect(within(compare).getByText(/Cuotas 6 a 8 · 3 × US\$ 300\.00/)).toBeInTheDocument();
    const sum = screen.getByText('Plan nuevo suma').parentElement as HTMLElement;
    expect(sum).toHaveTextContent('25,414.30');
    expect(sum).toHaveTextContent(/diferencia 0\.00/);
    // El plan de hoy también lleva símbolo, y la columna «Cuota» de los tramos.
    expect(within(compare).getByText(/Cuotas 6 a 39 · 34 × US\$ 511\.84/)).toBeInTheDocument();
    const tramos = screen.getByLabelText('Cuota del tramo 1').closest('table') as HTMLElement;
    expect(within(tramos).getByText(/^US\$ 531\.70/)).toBeInTheDocument();
    expect(within(tramos).getByText('la última US$ 531.60')).toBeInTheDocument();
    expect(screen.getByLabelText('Cuota del tramo 1').parentElement).toHaveTextContent('US$');
    expect(screen.getByText('Termina').parentElement).toHaveTextContent(/igual que antes/);
  });

  it('«Termina» dice «calculando…» mientras llega la vista previa, no «igual que antes»', async () => {
    show();
    let resolve!: (p: ReplanPreview) => void;
    api.replanPreview.mockReturnValue(new Promise<ReplanPreview>((r) => { resolve = r; }));
    await loaded();
    const ends = () => screen.getByText('Termina').parentElement as HTMLElement;
    expect(ends()).toHaveTextContent(/completa los tramos/);
    expect(ends()).not.toHaveTextContent(/igual que antes/);
    canonTramos();
    await waitFor(() => expect(ends()).toHaveTextContent(/calculando…/));
    expect(ends()).not.toHaveTextContent(/igual que antes/);
    await waitFor(() => expect(api.replanPreview).toHaveBeenCalled());
    resolve(tramosPreview());
    await waitFor(() => expect(ends()).toHaveTextContent(/igual que antes/));
  });

  it('no pide la vista previa con un tramo incompleto y dice qué falta', async () => {
    show();
    await loaded();
    type('Meses del tramo 1', '3');
    expect(await screen.findByText(/Cada tramo necesita su cuota/)).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 500));
    expect(api.replanPreview).not.toHaveBeenCalled();
    expect(save()).toBeDisabled();
  });

  it('sin motivo el botón está deshabilitado; con motivo guarda con el cuerpo de tramos', async () => {
    show();
    await loaded();
    canonTramos();
    await screen.findByText(/31 × US\$ 531\.70/);
    expect(save()).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'Pidió bajar la cuota' } });
    await waitFor(() => expect(save()).toBeEnabled());
    api.replan.mockResolvedValue({ revision: { id: 'r1', version: 1, reason: 'x', previous_items: [], created_by: 1, created_by_name: 'Ana', created_at: '2026-04-10T15:00:00Z' }, sale: replanSale() });
    fireEvent.click(save());
    await waitFor(() => expect(api.replan).toHaveBeenCalledWith('sale-42', { ...TRAMOS_BODY, reason: 'Pidió bajar la cuota' }));
    expect(api.replan).toHaveBeenCalledTimes(1);
  });

  it('con replan_requires_reason apagado el motivo es opcional y se puede guardar sin él', async () => {
    show({ rules: { replan_requires_reason: false } });
    await loaded();
    expect(screen.getByLabelText(/Motivo/)).toBeInTheDocument();
    expect(screen.getByText(/opcional/)).toBeInTheDocument();
    canonTramos();
    await screen.findByText(/31 × US\$ 531\.70/);
    await waitFor(() => expect(save()).toBeEnabled());
    api.replan.mockResolvedValue({ revision: { id: 'r1', version: 1, reason: 'Sin motivo', previous_items: [], created_by: 1, created_by_name: 'Ana', created_at: '2026-04-10T15:00:00Z' }, sale: replanSale() });
    fireEvent.click(save());
    await waitFor(() => expect(api.replan).toHaveBeenCalledWith('sale-42', TRAMOS_BODY));
  });

  it('un 409 abre la confirmación con el texto de cada aviso y el segundo envío lleva confirm_warnings', async () => {
    show({ preview: { ...tramosPreview(), warnings: ['termina_despues_de_la_entrega', 'cuota_bajo_el_minimo'] } });
    await loaded();
    canonTramos();
    await screen.findByText(/31 × US\$ 531\.70/);
    // los avisos ya se listan sobre el botón
    expect(screen.getAllByText(/vence después de la fecha de entrega/).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'Por la regalía' } });
    api.replan.mockRejectedValueOnce(axiosError(409, { warnings: ['termina_despues_de_la_entrega', 'cuota_bajo_el_minimo'] }));
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(save());
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/vence después de la fecha de entrega/)).toBeInTheDocument();
    expect(within(dialog).getByText(/por debajo de la cuota mínima/)).toBeInTheDocument();
    api.replan.mockResolvedValue({ revision: { id: 'r1', version: 1, reason: 'x', previous_items: [], created_by: 1, created_by_name: 'Ana', created_at: '2026-04-10T15:00:00Z' }, sale: replanSale() });
    fireEvent.click(within(dialog).getByRole('button', { name: /Guardar de todos modos/ }));
    await waitFor(() => expect(api.replan).toHaveBeenCalledTimes(2));
    expect(api.replan).toHaveBeenLastCalledWith('sale-42', { ...TRAMOS_BODY, reason: 'Por la regalía', confirm_warnings: true });
    expect(await screen.findByRole('button', { name: 'Enviar balance' })).toBeInTheDocument();
  });

  it('el éxito deja «Imprimir balance» y «Enviar balance» y vuelve a la venta', async () => {
    show();
    await loaded();
    canonTramos();
    await screen.findByText(/31 × US\$ 531\.70/);
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'ok' } });
    api.replan.mockResolvedValue({ revision: { id: 'r1', version: 2, reason: 'ok', previous_items: [], created_by: 1, created_by_name: 'Ana', created_at: '2026-04-10T15:00:00Z' }, sale: replanSale() });
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(save());
    expect(await screen.findByText(/Plan reacomodado/)).toBeInTheDocument();
    expect(screen.getByText(/versión 2/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Imprimir balance' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/sales/sale-42/balance.pdf'));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar balance' }));
    expect(await screen.findByRole('heading', { name: 'Enviar balance de cuotas' })).toBeInTheDocument();
  });

  it('un 400 separacion_pendiente muestra su mensaje y añade el detalle del servidor (cuánto falta)', async () => {
    show();
    await loaded();
    canonTramos();
    await screen.findByText(/31 × US\$ 531\.70/);
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'ok' } });
    api.replan.mockRejectedValue(axiosError(400, { detail: 'A la separación le faltan 500.00', code: 'separacion_pendiente' }));
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(save());
    expect(await screen.findByText('La separación todavía no está saldada: el plan nuevo debe incluir una sola separación por lo que falta. A la separación le faltan 500.00')).toBeInTheDocument();
  });

  it('un error de la vista previa se muestra y deja el botón deshabilitado', async () => {
    show();
    api.replanPreview.mockRejectedValue(axiosError(400, { detail: 'Los tramos suman 34 cuotas y hay 35 fechas', code: 'plan_invalido' }));
    await loaded();
    canonTramos();
    expect(await screen.findByText(/Los tramos suman 34 cuotas/)).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });
});

describe('reacomodo cuota por cuota', () => {
  const goLines = async () => {
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Editar cuota por cuota' }));
    await screen.findAllByLabelText('Monto de Pago extra');
  };

  it('con la diferencia de −10.00 el botón queda deshabilitado y la diferencia sale con signo y moneda', async () => {
    show();
    await goLines();
    const amount = screen.getAllByLabelText(/^Monto de Cuota 1 \//)[0] as HTMLInputElement;
    fireEvent.change(amount, { target: { value: '521.84' } });
    const sum = screen.getByText('Plan nuevo suma').parentElement as HTMLElement;
    expect(sum).toHaveTextContent('25,424.30');
    expect(sum).toHaveTextContent(/diferencia -US\$ 10\.00/);
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'ok' } });
    expect(save()).toBeDisabled();
    expect(api.replanPreview).not.toHaveBeenCalled();
  });

  it('cuadrado, pide la vista previa y guarda con {lines}', async () => {
    show();
    await goLines();
    // 10.00 menos en la primera cuota y 10.00 más en la segunda: sigue cuadrando
    const montos = screen.getAllByLabelText(/^Monto de Cuota \d+ \//) as HTMLInputElement[];
    fireEvent.change(montos[0], { target: { value: '501.84' } });
    fireEvent.change(montos[1], { target: { value: '521.84' } });
    await waitFor(() => expect(api.replanPreview).toHaveBeenCalled());
    const body = api.replanPreview.mock.calls.at(-1)![1];
    expect(body.lines).toHaveLength(38);
    expect(body.lines![0]).toEqual({ kind: 'adicional', due_date: '2026-11-30', amount: '2500.00' });
    expect(body.lines![3]).toEqual({ kind: 'cuota', due_date: '2026-03-30', amount: '501.84' });
    expect(body).not.toHaveProperty('tramos');
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'ok' } });
    api.replan.mockResolvedValue({ revision: { id: 'r1', version: 1, reason: 'ok', previous_items: [], created_by: 1, created_by_name: 'Ana', created_at: '2026-04-10T15:00:00Z' }, sale: replanSale() });
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(save());
    await waitFor(() => expect(api.replan).toHaveBeenCalledWith('sale-42', { lines: body.lines, reason: 'ok' }));
  });
});

describe('estado y permiso', () => {
  it.each([
    ['entregada', /ya fue entregada/],
    ['cancelada', /está cancelada/],
    ['borrador', /todavía es un borrador/],
  ] as const)('una venta %s dice por qué no se puede reacomodar y enlaza a la venta', async (status, text) => {
    show({ sale: replanSale({ status }) });
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar plan nuevo' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Volver a la venta/ }).length).toBeGreaterThan(0);
    expect(api.replanPreview).not.toHaveBeenCalled();
  });

  it('sin sales.edit_plan muestra el aviso de permiso y no llama a la API', async () => {
    show({ permissions: ['constructora.sales.view'] });
    expect(await screen.findByText('No tienes permiso para ver esta sección.')).toBeInTheDocument();
    expect(api.getSale).not.toHaveBeenCalled();
  });
});
