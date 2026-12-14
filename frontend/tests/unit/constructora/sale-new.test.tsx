import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { canonPreview, canonSale } from './fixtures';
import type { Building, Lead, Project, SaleDraft, Unit } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/download', () => ({ openPdf: vi.fn(), downloadFile: vi.fn(), downloadPdf: vi.fn() }));
vi.mock('@/lib/api/customers', () => ({ customersAPI: { getCustomers: vi.fn(), getCustomer: vi.fn() } }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    getProject: vi.fn(), listProjects: vi.fn(), projectUnits: vi.fn(), listBuildings: vi.fn(), getUnit: vi.fn(),
    listSellers: vi.fn(), planPreview: vi.fn(), createSale: vi.fn(), getLead: vi.fn(),
    getSaleDraft: vi.fn(), createSaleDraft: vi.fn(), updateSaleDraft: vi.fn(),
    promisePdfUrl: (id: string) => `/api/constructora/sales/${id}/promise.pdf`,
  },
}));

import NewSalePage from '@/app/constructora/sales/new/page';
import { constructoraAPI } from '@/lib/api/constructora';
import { customersAPI } from '@/lib/api/customers';
import { openPdf } from '@/lib/api/download';
import { initialState, planDefaults, type WizardState } from '@/lib/constructora/sale-wizard';

const api = vi.mocked(constructoraAPI);
const CREATE = ['constructora.sales.create', 'constructora.sales.view', 'constructora.projects.view'];

const project: Project = {
  id: 'p1', name: 'Residencial Gabriel III', code: 'GAB', currency: 'USD', status: 'en_venta',
  default_initial_pct: '25.00', default_reservation: '1000.00', default_signing: '2000.00', default_installments: 40,
} as Project;
const building: Building = { id: 'b1', project: 'p1', name: 'Ed. 1', floors: 2, created_at: '', updated_at: '' };
const unit = (number: string, status: Unit['status'] = 'disponible'): Unit => ({
  id: `u${number}`, project: 'p1', building: 'b1', building_name: 'Ed. 1', floor: Number(number[0]), number,
  unit_type: 't1', unit_type_name: '2 hab', area_m2: '96.40', list_price: '133894.00', currency: 'USD',
  photo: null, floor_plan: null, effective_floor_plan: null, status, created_at: '', updated_at: '',
});
const u201 = unit('201');
const customers = [
  { id: 'cust-1', full_name: 'María Fernández', id_number: '001-0000001-1', phone: '8095550101' },
  { id: 'cust-2', full_name: 'Pedro Pérez', id_number: '001-0000002-2', phone: '8095550102' },
];
const axiosError = (status: number, data: unknown) => Object.assign(new Error('x'), { response: { status, data } });

function show(url = '/constructora/sales/new') {
  return renderWithQuery(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/constructora/sales/new" element={<NewSalePage />} />
        <Route path="/constructora/sales/:id" element={<div>DETALLE de la venta</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

async function pickCustomer(text = 'María', label = 'Cliente', option: RegExp = /María Fernández/) {
  fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

async function chooseProject() {
  await screen.findByRole('option', { name: /Residencial Gabriel III/ });
  fireEvent.change(screen.getByLabelText('Proyecto'), { target: { value: 'p1' } });
}

async function pickUnit() {
  await chooseProject();
  fireEvent.click(await screen.findByRole('button', { name: /Ed\. 1 · 201/ }));
}

/** Del paso 1 al 3 con la venta canónica; espera a que la vista previa llegue. */
async function toPlan() {
  await pickCustomer();
  click('Siguiente · unidad');
  await pickUnit();
  click('Siguiente · plan de pagos');
  await screen.findAllByText('US$ 511.84');
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.current = authValue({ permissions: CREATE });
  api.getProject.mockResolvedValue(project as never);
  api.listProjects.mockResolvedValue({ count: 1, next: null, previous: null, results: [project] } as never);
  api.projectUnits.mockResolvedValue([u201, unit('202', 'vendida')] as never);
  api.listBuildings.mockResolvedValue({ count: 1, next: null, previous: null, results: [building] } as never);
  api.getUnit.mockResolvedValue(u201 as never);
  api.listSellers.mockResolvedValue([
    { id: 's3', name: 'Carlos Tejada', kind: 'externo', is_active: true, active_sales: 0, user: null, has_access: false, is_selling: true, notes: '' },
    { id: 's4', name: 'Yuli Díaz', kind: 'oficina', is_active: true, active_sales: 0, user: null, has_access: false, is_selling: true, notes: '' },
    { id: 's5', name: 'Baja Inactiva', kind: 'oficina', is_active: false, active_sales: 1, user: null, has_access: false, is_selling: true, notes: '' },
  ] as never);
  api.planPreview.mockResolvedValue(canonPreview() as never);
  api.createSale.mockResolvedValue(canonSale() as never);
  vi.mocked(customersAPI.getCustomer).mockImplementation((async (id: string) => customers.find((c) => c.id === id)) as never);
  vi.mocked(customersAPI.getCustomers).mockResolvedValue({ count: 2, next: null, previous: null, results: customers } as never);
});

describe('Nueva venta — acceso', () => {
  it('sin constructora.sales.create muestra el aviso y no llama a la API', async () => {
    auth.current = authValue({ permissions: ['constructora.sales.view'] });
    show();
    expect(await screen.findByText('No tienes permiso para ver esta sección.')).toBeInTheDocument();
    expect(api.getProject).not.toHaveBeenCalled();
    expect(api.listSellers).not.toHaveBeenCalled();
  });
});

describe('Nueva venta — pasos 1 y 2', () => {
  it('busca clientes en el servidor con espera y enlaza a «Crear cliente»', async () => {
    show();
    const input = await screen.findByLabelText('Cliente');
    fireEvent.change(input, { target: { value: 'Mar' } });
    expect(customersAPI.getCustomers).not.toHaveBeenCalled();
    await waitFor(() => expect(customersAPI.getCustomers).toHaveBeenCalledWith({ search: 'Mar', page_size: 8 }, { skipForbiddenRedirect: true }));
    expect(screen.getByRole('link', { name: 'Crear cliente' })).toHaveAttribute('href', '/customers/new');
    expect(screen.getByRole('button', { name: 'Siguiente · unidad' })).toBeDisabled();
    fireEvent.click(await screen.findByRole('option', { name: /María Fernández/ }));
    expect(screen.getByRole('button', { name: 'Siguiente · unidad' })).toBeEnabled();
  });

  it('el vendedor se elige con su tipo y sólo los activos', async () => {
    show();
    const select = await screen.findByLabelText('Quién cerró la venta');
    await screen.findByRole('option', { name: 'Carlos Tejada · externo' });
    const options = within(select).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Yo (quien registra la venta)', 'Carlos Tejada · externo', 'Yuli Díaz · oficina']);
  });

  it('el co-comprador no puede ser el mismo cliente y viaja en la venta', async () => {
    show();
    await pickCustomer();
    fireEvent.click(screen.getByRole('button', { name: 'Agregar co-comprador' }));
    fireEvent.change(screen.getByLabelText('Co-comprador'), { target: { value: 'Pe' } });
    expect(await screen.findByRole('option', { name: /Pedro Pérez/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /María Fernández/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /Pedro Pérez/ }));

    click('Siguiente · unidad');
    await pickUnit();
    click('Siguiente · plan de pagos');
    await screen.findAllByText('US$ 511.84');
    click('Siguiente · revisar');
    expect(screen.getByText('Co-comprador')).toBeInTheDocument();
    click('Confirmar venta');
    await waitFor(() => expect(api.createSale).toHaveBeenCalled());
    expect(api.createSale.mock.calls[0][0]).toMatchObject({ customer: 'cust-1', co_buyer: 'cust-2' });
  });

  it('sólo las unidades disponibles se eligen', async () => {
    show();
    await pickCustomer();
    click('Siguiente · unidad');
    await chooseProject();
    const sold = await screen.findByRole('button', { name: /Ed\. 1 · 202/ });
    expect(sold).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(sold);
    expect(screen.getByRole('button', { name: 'Siguiente · plan de pagos' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Ed\. 1 · 201/ }));
    expect(screen.getByRole('button', { name: 'Siguiente · plan de pagos' })).toBeEnabled();
  });
});

describe('Nueva venta — paso 3 y confirmar', () => {
  it('con los valores canónicos muestra 39 cuotas de US$ 511.84 y la última de US$ 511.74', async () => {
    show();
    await toPlan();
    expect(screen.getAllByText('US$ 511.84')).toHaveLength(39);
    const last = screen.getByText('US$ 511.74').closest('tr') as HTMLElement;
    expect(within(last).getByText('Cuota 40 / 40')).toBeInTheDocument();
    // La vista previa recibe lo del proyecto y de la unidad.
    expect(api.planPreview).toHaveBeenCalledWith({
      unit: 'u201', agreed_price: '133894.00', initial_pct: '25.00', reservation: '1000.00', signing: '2000.00', installments: 40,
    });
  });

  it('cambiar el precio pide una vista previa nueva 400 ms después, no una por tecla', async () => {
    show();
    await toPlan();
    api.planPreview.mockClear();
    const price = screen.getByLabelText('Precio de venta');
    fireEvent.change(price, { target: { value: '1' } });
    fireEvent.change(price, { target: { value: '14' } });
    fireEvent.change(price, { target: { value: '140000.00' } });
    expect(screen.getByRole('button', { name: 'Siguiente · revisar' })).toBeDisabled();
    await waitFor(() => expect(api.planPreview).toHaveBeenCalledTimes(1));
    expect(api.planPreview).toHaveBeenCalledWith(expect.objectContaining({ agreed_price: '140000.00' }));
  });

  it('un 400 {plan} se muestra sobre el plan y no deja avanzar', async () => {
    api.planPreview.mockRejectedValue(axiosError(400, { plan: ['Separación, firma y pagos adicionales superan el inicial.'] }));
    show();
    await pickCustomer();
    click('Siguiente · unidad');
    await pickUnit();
    click('Siguiente · plan de pagos');
    const alert = await screen.findByText('Separación, firma y pagos adicionales superan el inicial.');
    expect(alert.closest('[role="alert"]')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Siguiente · revisar' })).toBeDisabled();
  });

  it('línea por línea: con la suma distinta del inicial no avanza y muestra la diferencia', async () => {
    show();
    await toPlan();
    click('Editar línea por línea');
    const amount = await screen.findByLabelText('Monto de Cuota 1 / 40');
    expect(screen.getByRole('status')).toHaveTextContent('Cuadra');
    expect(screen.getByRole('button', { name: 'Siguiente · revisar' })).toBeEnabled();

    fireEvent.change(amount, { target: { value: '511.85' } });
    expect(screen.getByRole('status')).toHaveTextContent('Sobran US$ 0.01');
    expect(screen.getByRole('button', { name: 'Siguiente · revisar' })).toBeDisabled();

    fireEvent.change(amount, { target: { value: '511.84' } });
    click('Siguiente · revisar');
    click('Confirmar venta');
    await waitFor(() => expect(api.createSale).toHaveBeenCalledTimes(1));
    const body = api.createSale.mock.calls[0][0] as { lines: { kind: string; order: number }[]; reservation?: string };
    expect(body.lines).toHaveLength(44);
    expect(body.lines.map((l) => l.order)).toEqual(Array.from({ length: 44 }, (_, i) => i + 1));
    expect(body.lines[43].kind).toBe('entrega');
    expect(body.reservation).toBeUndefined();
  });

  it('«Confirmar venta» dos veces crea una sola venta y abre el detalle', async () => {
    show();
    await toPlan();
    click('Siguiente · revisar');
    const confirm = screen.getByRole('button', { name: 'Confirmar venta' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText('DETALLE de la venta')).toBeInTheDocument();
    expect(api.createSale).toHaveBeenCalledTimes(1);
    expect(api.createSale).toHaveBeenCalledWith({
      customer: 'cust-1', unit: 'u201', agreed_price: '133894.00', initial_pct: '25.00', reservation: '1000.00',
      signing: '2000.00', installments: 40,
    });
  });

  it('con la vendedora elegida y el prospecto, el cuerpo lleva seller y lead', async () => {
    api.getLead.mockResolvedValue({
      id: 'l1', project: 'p1', project_name: 'Residencial Gabriel III', unit: 'u201', unit_label: 'Ed. 1 · 201',
      name: 'Miguel Ángel Rosario', phone: '829-555-0142',
    } as Lead as never);
    show('/constructora/sales/new?lead=l1');
    expect(await screen.findByText('Miguel Ángel Rosario')).toBeInTheDocument();
    expect(screen.getByText(/que pidió Residencial Gabriel III · Ed\. 1 · 201/)).toBeInTheDocument();
    await waitFor(() => expect(customersAPI.getCustomers).toHaveBeenCalledWith({ search: 'Miguel Ángel Rosario', page_size: 8 }, { skipForbiddenRedirect: true }));
    fireEvent.click(await screen.findByRole('option', { name: /María Fernández/ }));
    await screen.findByRole('option', { name: 'Carlos Tejada · externo' });
    fireEvent.change(screen.getByLabelText('Quién cerró la venta'), { target: { value: 's3' } });
    click('Siguiente · unidad');
    // La unidad del prospecto ya viene puesta.
    expect(screen.getAllByText('Ed. 1 · 201').length).toBeGreaterThan(0);
    click('Siguiente · plan de pagos');
    await screen.findAllByText('US$ 511.84');
    click('Siguiente · revisar');
    click('Confirmar venta');
    await waitFor(() => expect(api.createSale).toHaveBeenCalled());
    expect(api.createSale.mock.calls[0][0]).toMatchObject({ lead: 'l1', seller: 's3', unit: 'u201' });
  });

  it('el detail de «unidad ya tomada» devuelve al paso 2 con el mensaje', async () => {
    api.createSale.mockRejectedValue(axiosError(400, { detail: ['La unidad 201 no está disponible (Vendida).'] }));
    show();
    await toPlan();
    click('Siguiente · revisar');
    click('Confirmar venta');
    expect(await screen.findByText('¿Qué unidad compra?')).toBeInTheDocument();
    expect(screen.getByText('La unidad 201 no está disponible (Vendida).')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Siguiente · plan de pagos' })).toBeDisabled();
  });

  it('un 400 de plan al confirmar vuelve al paso 3 con el mensaje', async () => {
    api.createSale.mockRejectedValue(axiosError(400, { plan: ['La suma del plan (1) no coincide con el inicial (2).'] }));
    show();
    await toPlan();
    click('Siguiente · revisar');
    click('Confirmar venta');
    expect(await screen.findByText('La suma del plan (1) no coincide con el inicial (2).')).toBeInTheDocument();
    expect(screen.getByText('Plan de pagos', { selector: 'h2' })).toBeInTheDocument();
  });

  it('la casilla abre la promesa de compraventa y luego va al detalle', async () => {
    vi.mocked(openPdf).mockResolvedValue(undefined);
    show();
    await toPlan();
    click('Siguiente · revisar');
    fireEvent.click(screen.getByLabelText('Abrir la promesa de compraventa al confirmar'));
    click('Confirmar venta');
    expect(await screen.findByText('DETALLE de la venta')).toBeInTheDocument();
    expect(openPdf).toHaveBeenCalledWith('/api/constructora/sales/sale-42/promise.pdf');
  });

  it('sin la casilla no abre la promesa', async () => {
    show();
    await toPlan();
    click('Siguiente · revisar');
    click('Confirmar venta');
    await screen.findByText('DETALLE de la venta');
    expect(openPdf).not.toHaveBeenCalled();
  });
});

describe('Nueva venta — entradas por URL', () => {
  it('`?unit=` empieza en el paso 1 con la unidad ya puesta', async () => {
    show('/constructora/sales/new?unit=u201');
    await screen.findByText('¿Quién compra?');
    await waitFor(() => expect(api.getUnit).toHaveBeenCalledWith('u201'));
    await pickCustomer();
    click('Siguiente · unidad');
    await screen.findByRole('option', { name: /Residencial Gabriel III/ });
    expect(screen.getByLabelText('Proyecto')).toHaveValue('p1');
    expect(screen.getByRole('button', { name: 'Siguiente · plan de pagos' })).toBeEnabled();
  });

  it('`?project=` deja el proyecto elegido en el paso 2', async () => {
    show('/constructora/sales/new?project=p1');
    await pickCustomer();
    click('Siguiente · unidad');
    await screen.findByRole('option', { name: /Residencial Gabriel III/ });
    expect(screen.getByLabelText('Proyecto')).toHaveValue('p1');
  });
});

describe('Nueva venta — borradores', () => {
  const draftOf = (state: WizardState, id = 'd1'): SaleDraft => ({
    id, label: 'x', lead: null, created_at: '', updated_at: '', data: { ...state },
  });
  const state3 = (): WizardState =>
    initialState({
      step: 3, customer: { id: 'cust-1', name: 'María Fernández' }, project: 'p1', unit: 'u201', unitLabel: 'Ed. 1 · 201',
      plan: planDefaults(u201, project), seller: 's3',
    });

  it('«Guardar borrador» crea la primera vez y actualiza después; la etiqueta es cliente + unidad', async () => {
    api.createSaleDraft.mockResolvedValue({ id: 'd9' } as never);
    api.updateSaleDraft.mockResolvedValue({ id: 'd9' } as never);
    show();
    await screen.findByText('¿Quién compra?');
    click('Guardar borrador');
    await waitFor(() => expect(api.createSaleDraft).toHaveBeenCalledTimes(1));
    expect(api.createSaleDraft.mock.calls[0][0]).toMatchObject({ label: 'Venta sin cliente', data: { step: 1, customer: null } });

    await pickCustomer();
    click('Siguiente · unidad');
    await pickUnit();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar borrador' })).toBeEnabled());
    click('Guardar borrador');
    await waitFor(() => expect(api.updateSaleDraft).toHaveBeenCalledTimes(1));
    const [id, body] = api.updateSaleDraft.mock.calls[0];
    expect(id).toBe('d9');
    expect(body).toMatchObject({
      label: 'María Fernández · Ed. 1 · 201',
      data: { step: 2, customer: { id: 'cust-1', name: 'María Fernández' }, unit: 'u201', project: 'p1' },
    });
    expect(api.createSaleDraft).toHaveBeenCalledTimes(1);
  });

  it('`?draft=` reabre el asistente donde quedó y al confirmar manda draft', async () => {
    api.getSaleDraft.mockResolvedValue(draftOf(state3()) as never);
    show('/constructora/sales/new?draft=d1');
    expect(await screen.findByText('Plan de pagos', { selector: 'h2' })).toBeInTheDocument();
    expect(screen.getByText(/María Fernández · Ed\. 1 · 201/)).toBeInTheDocument();
    await screen.findAllByText('US$ 511.84');
    click('Siguiente · revisar');
    click('Confirmar venta');
    await waitFor(() => expect(api.createSale).toHaveBeenCalled());
    expect(api.createSale.mock.calls[0][0]).toMatchObject({ customer: 'cust-1', unit: 'u201', seller: 's3', draft: 'd1' });
  });

  it('guardar de nuevo un borrador reabierto lo actualiza, no crea otro', async () => {
    api.getSaleDraft.mockResolvedValue(draftOf(state3()) as never);
    api.updateSaleDraft.mockResolvedValue({ id: 'd1' } as never);
    show('/constructora/sales/new?draft=d1');
    await screen.findByText('Plan de pagos', { selector: 'h2' });
    click('Guardar borrador');
    await waitFor(() => expect(api.updateSaleDraft).toHaveBeenCalledWith('d1', expect.objectContaining({ data: expect.objectContaining({ step: 3 }) })));
    expect(api.createSaleDraft).not.toHaveBeenCalled();
  });

  it('si la unidad del borrador ya no está disponible lo dice y vuelve al paso 2', async () => {
    api.getSaleDraft.mockResolvedValue(draftOf(state3()) as never);
    api.getUnit.mockResolvedValue(unit('201', 'vendida') as never);
    show('/constructora/sales/new?draft=d1');
    expect(await screen.findByText('¿Qué unidad compra?')).toBeInTheDocument();
    expect(screen.getByText(/La unidad Ed\. 1 · 201 ya no está disponible/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Siguiente · plan de pagos' })).toBeDisabled();
  });

  it('un borrador que no existe muestra el error y un enlace de vuelta', async () => {
    api.getSaleDraft.mockRejectedValue(axiosError(404, { detail: 'No encontrado.' }));
    show('/constructora/sales/new?draft=zzz');
    expect(await screen.findByText(/No encontrado/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Volver a ventas' })).toHaveAttribute('href', '/constructora/sales');
  });
});

describe('Nueva venta — correcciones de la revisión', () => {
  async function toReview() {
    await toPlan();
    click('Siguiente · revisar');
  }

  it.each([
    ['customer', 'El cliente no existe.'],
    ['seller', 'El vendedor no es un usuario activo de la financiera.'],
    ['co_buyer', 'El co-comprador no puede ser el mismo cliente.'],
  ])('un 400 con %s vuelve al paso 1 y muestra el mensaje', async (field, message) => {
    api.createSale.mockRejectedValue(axiosError(400, { [field]: [message] }));
    show();
    await toReview();
    click('Confirmar venta');
    expect(await screen.findByText('¿Quién compra?')).toBeInTheDocument();
    expect(screen.getAllByText(message).length).toBeGreaterThan(0);
  });

  const draftAt = (over: Partial<WizardState>): SaleDraft => ({
    id: 'd1', label: 'x', lead: null, created_at: '', updated_at: '',
    data: { ...initialState({ customer: { id: 'cust-1', name: 'María Fernández' }, ...over }) },
  });

  it('un borrador con un vendedor que ya no está activo lo limpia y lo avisa', async () => {
    api.getSaleDraft.mockResolvedValue(draftAt({ seller: 's5' }) as never);
    show('/constructora/sales/new?draft=d1');
    expect(await screen.findByText('El vendedor del borrador ya no está activo; elige otro.')).toBeInTheDocument();
    await screen.findByRole('option', { name: 'Carlos Tejada · externo' });
    expect(screen.getByLabelText('Quién cerró la venta')).toHaveValue('');
  });

  it('un borrador con un cliente que ya no existe (404) lo limpia, avisa y se queda en el paso 1', async () => {
    api.getSaleDraft.mockResolvedValue(
      draftAt({ step: 3, project: 'p1', unit: 'u201', unitLabel: 'Ed. 1 · 201', plan: planDefaults(u201, project) }) as never,
    );
    vi.mocked(customersAPI.getCustomer).mockRejectedValue(axiosError(404, { detail: 'No encontrado.' }));
    show('/constructora/sales/new?draft=d1');
    expect(await screen.findByText('¿Quién compra?')).toBeInTheDocument();
    expect(screen.getByText('El cliente del borrador ya no existe; elige otro.')).toBeInTheDocument();
    expect(screen.getByLabelText('Cliente')).toBeInTheDocument();
  });

  it('un co-comprador que ya no existe se quita con aviso', async () => {
    api.getSaleDraft.mockResolvedValue(draftAt({ coBuyer: { id: 'cust-2', name: 'Pedro Pérez' } }) as never);
    vi.mocked(customersAPI.getCustomer).mockImplementation((async (id: string) => {
      if (id === 'cust-2') throw axiosError(404, { detail: 'No encontrado.' });
      return customers[0];
    }) as never);
    show('/constructora/sales/new?draft=d1');
    expect(await screen.findByText('El co-comprador del borrador ya no existe; elige otro.')).toBeInTheDocument();
    expect(screen.queryByText('Pedro Pérez')).not.toBeInTheDocument();
  });

  it('tras crear la venta, mientras se abre la promesa, no se puede guardar borrador ni confirmar otra vez', async () => {
    let release: () => void = () => {};
    vi.mocked(openPdf).mockReturnValue(new Promise<void>((r) => { release = r; }));
    show();
    await toReview();
    fireEvent.click(screen.getByLabelText('Abrir la promesa de compraventa al confirmar'));
    click('Confirmar venta');
    await waitFor(() => expect(openPdf).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Guardar borrador' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Confirmar venta' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Atrás' })).toBeDisabled();
    release();
    expect(await screen.findByText('DETALLE de la venta')).toBeInTheDocument();
  });

  it('no deja confirmar mientras se guarda un borrador', async () => {
    api.createSaleDraft.mockReturnValue(new Promise(() => {}) as never);
    show();
    await toReview();
    click('Guardar borrador');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar venta' })).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar venta' }));
    expect(api.createSale).not.toHaveBeenCalled();
  });

  it('un 403 al leer los vendedores se explica en el paso, con el permiso que falta', async () => {
    api.listSellers.mockRejectedValue(axiosError(403, { detail: 'No tiene permiso.' }));
    show();
    expect(await screen.findByText(/constructora\.sales\.view/)).toBeInTheDocument();
  });

  it('un 403 al leer el prospecto se explica y el asistente sigue', async () => {
    api.getLead.mockRejectedValue(axiosError(403, { detail: 'No tiene permiso.' }));
    show('/constructora/sales/new?lead=l1');
    expect(await screen.findByText(/constructora\.leads\.view/)).toBeInTheDocument();
    expect(screen.getByText('¿Quién compra?')).toBeInTheDocument();
  });
});
