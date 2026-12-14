import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import type { BankAccount, ConstructoraSettings, ManualRate, Project, Seller, TodayRate } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    getSettings: vi.fn(), patchSettings: vi.fn(), rotateKey: vi.fn(), getRules: vi.fn(), holdImpact: vi.fn(),
    todayRate: vi.fn(), listRates: vi.fn(), setRate: vi.fn(),
    listSellers: vi.fn(), putSeller: vi.fn(),
    listProjects: vi.fn(), patchProject: vi.fn(), listTeam: vi.fn(),
    promisePreviewUrl: () => '/api/constructora/settings/promise-preview/',
  },
}));
vi.mock('@/lib/api/download', () => ({ openPdf: vi.fn() }));
vi.mock('@/lib/api/cashbox', () => ({
  cashboxAPI: { getActiveSessions: vi.fn() },
  bankAccountsAPI: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
}));

import SettingsConstructoraPage from '@/app/settings/constructora/page';
import { constructoraAPI } from '@/lib/api/constructora';
import { bankAccountsAPI } from '@/lib/api/cashbox';
import { openPdf } from '@/lib/api/download';
import { toast } from 'sonner';

const KEY = 'pk_live_0123456789abcdef0123456789abcdef';
const NEW_KEY = 'pk_live_fedcba9876543210fedcba9876543210';

const ALL = [
  'constructora.settings', 'constructora.sales.view', 'constructora.projects.view', 'cashbox.view', 'cashbox.registers',
];

function settings(over: Partial<ConstructoraSettings> = {}): ConstructoraSettings {
  return {
    public_key: KEY, public_key_rotated_at: '2026-04-01T12:00:00Z',
    allowed_origins: ['https://martinsa.com.do'], inquiry_emails: ['ventas@martinsa.com.do'], inquiry_phones: ['809-555-0100'],
    accepted_currencies: ['DOP', 'USD'], allocate_oldest_first: true, rate_side: 'auto', show_rate_credit: true,
    promise_clauses: '', cancel_requires_totp: false, replan_requires_reason: true, commission_pay_requires_totp: false,
    hold_days: 0, reminder_enabled: false, reminder_days: 3,
    ...over,
  };
}

const project: Project = {
  id: 'p1', name: 'Residencial Gabriel III', code: 'GAB', currency: 'USD', status: 'activo',
  publish_price: true, notify_channel: 'ambos', commission_enabled: false, commission_type: '', commission_value: null,
  commission_earned_on: '', notify_buyer: true,
} as unknown as Project;

const seller = (over: Partial<Seller> = {}): Seller => ({
  id: 7, name: 'Carlos Tejada', kind: 'oficina', active_sales: 2, has_profile: false, is_active: true, notes: '',
  email: 'carlos@martinsa.test', id_type: '', id_number: '', phone: '', address: '', bank_name: '', bank_account_type: '', bank_account_number: '', ...over,
});

const account = (over: Partial<BankAccount> = {}): BankAccount => ({
  id: 'b1', bank_name: 'Banco Popular', name: 'Cuenta US$', number_last4: '1234', currency: 'USD', is_active: true,
  created_at: '', updated_at: '', ...over,
});

const today: TodayRate = {
  rate: { buy: '62.5000', sell: '62.8500', date: '2026-04-10', source: 'bcrd', is_fallback: false, credit: { label: 'Tasa: Divisa', url: 'https://divisa.do' } },
};

const manual = (over: Partial<ManualRate> = {}): ManualRate => ({
  id: 'r1', date: '2026-04-09', pair: 'USD_DOP', buy: '62.4000', sell: '62.8000', set_by: 1, ...over,
});

const page = () => renderWithQuery(<MemoryRouter><SettingsConstructoraPage /></MemoryRouter>);
const region = (name: string) => screen.getByRole('region', { name });
const loaded = async () => { await screen.findByRole('region', { name: 'Reglas de las ventas' }); };
const save = (name: string) => fireEvent.click(within(region(name)).getByRole('button', { name: 'Guardar cambios' }));

/** 400 de DRF. */
const bad = (data: unknown, status = 400) => Object.assign(new Error('x'), { response: { status, data } });

const clipboard = { writeText: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  auth.current = authValue({ permissions: ALL });
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
  clipboard.writeText.mockResolvedValue(undefined);
  vi.mocked(constructoraAPI.getSettings).mockResolvedValue(settings());
  vi.mocked(constructoraAPI.patchSettings).mockImplementation(async (body) => settings(body as Partial<ConstructoraSettings>));
  vi.mocked(constructoraAPI.rotateKey).mockResolvedValue({ public_key: NEW_KEY });
  vi.mocked(constructoraAPI.holdImpact).mockResolvedValue({ count: 0 });
  vi.mocked(constructoraAPI.getRules).mockResolvedValue({} as never);
  vi.mocked(constructoraAPI.todayRate).mockResolvedValue(today);
  vi.mocked(constructoraAPI.listRates).mockResolvedValue([manual()]);
  vi.mocked(constructoraAPI.setRate).mockResolvedValue(manual());
  vi.mocked(constructoraAPI.listSellers).mockResolvedValue([seller(), seller({ id: 8, name: 'Ana Externa', kind: 'externo', has_profile: true, notes: 'Corredora' })]);
  vi.mocked(constructoraAPI.putSeller).mockResolvedValue(seller());
  vi.mocked(constructoraAPI.listProjects).mockResolvedValue({ count: 1, next: null, previous: null, results: [project] } as never);
  vi.mocked(constructoraAPI.patchProject).mockResolvedValue(project);
  vi.mocked(constructoraAPI.listTeam).mockResolvedValue([{ id: 1, full_name: 'Yuli Peña', email: 'yuli@martinsa.com.do', is_active: true }] as never);
  vi.mocked(bankAccountsAPI.list).mockResolvedValue([account()]);
  vi.mocked(bankAccountsAPI.create).mockResolvedValue(account());
  vi.mocked(bankAccountsAPI.update).mockResolvedValue(account());
});

describe('Configuración › Constructora: acceso', () => {
  it('sin `constructora.settings` muestra el aviso y no llama a la API', async () => {
    auth.current = authValue({ permissions: ['constructora.sales.view', 'cashbox.registers'] });
    page();
    expect(await screen.findByText('No tienes permiso para ver esta sección.')).toBeTruthy();
    expect(constructoraAPI.getSettings).not.toHaveBeenCalled();
    expect(constructoraAPI.listProjects).not.toHaveBeenCalled();
    expect(bankAccountsAPI.list).not.toHaveBeenCalled();
  });

  it('no dibuja las secciones cuyo permiso falta', async () => {
    auth.current = authValue({ permissions: ['constructora.settings'] });
    page();
    await loaded();
    expect(screen.queryByRole('region', { name: 'Cuentas de banco' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Vendedores' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Reglas por proyecto' })).toBeNull();
    expect(constructoraAPI.listSellers).not.toHaveBeenCalled();
    expect(constructoraAPI.listProjects).not.toHaveBeenCalled();
    expect(constructoraAPI.todayRate).not.toHaveBeenCalled();
    // La tasa manual sí se puede poner (permiso de configuración).
    expect(within(region('Tasa de hoy')).getByRole('button', { name: 'Poner la tasa' })).toBeTruthy();
  });

  it('cuentas de banco: sin `cashbox.registers` no hay sección ni se piden las cuentas', async () => {
    auth.current = authValue({ permissions: ['constructora.settings', 'constructora.sales.view', 'cashbox.view'] });
    page();
    await loaded();
    expect(screen.queryByRole('region', { name: 'Cuentas de banco' })).toBeNull();
    expect(bankAccountsAPI.list).not.toHaveBeenCalled();
  });
});

describe('Monedas y tasa', () => {
  it('«Guardar» sólo manda lo que cambió y deja el botón apagado sin cambios', async () => {
    page();
    await loaded();
    const btn = within(region('Monedas y tasa')).getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('US$ (dólares)'));
    expect(btn.disabled).toBe(false);
    save('Monedas y tasa');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ accepted_currencies: ['DOP'] }));
    expect(vi.mocked(constructoraAPI.patchSettings).mock.calls[0][0]).not.toHaveProperty('rate_side');
  });

  it('no deja desmarcar las dos monedas', async () => {
    page();
    await loaded();
    fireEvent.click(screen.getByLabelText('US$ (dólares)'));
    const dop = screen.getByLabelText('RD$ (pesos)') as HTMLInputElement;
    expect(dop.checked).toBe(true);
    expect(dop.disabled).toBe(true);
    expect(screen.getByText(/al menos una moneda/i)).toBeTruthy();
  });

  it('ya no hay interruptor del crédito: una nota dice cuándo aparece y `show_rate_credit` no se manda', async () => {
    page();
    await loaded();
    expect(screen.queryByLabelText('Mostrar el crédito de la tasa')).toBeNull();
    expect(within(region('Monedas y tasa')).getByText('El crédito “Tasa: Divisa” aparece en el recibo y junto a la tasa siempre que la tasa venga de Divisa. Con una tasa puesta a mano no aparece.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('De dónde sale la tasa'), { target: { value: 'manual' } });
    save('Monedas y tasa');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ rate_side: 'manual' }));
  });

  it('un 400 se ve bajo el campo y el formulario queda como el usuario lo dejó', async () => {
    vi.mocked(constructoraAPI.patchSettings).mockRejectedValue(bad({ accepted_currencies: ['Moneda no aceptada: sólo RD$ (DOP) y US$ (USD).'] }));
    page();
    await loaded();
    fireEvent.click(screen.getByLabelText('US$ (dólares)'));
    save('Monedas y tasa');
    expect(await screen.findByText('Moneda no aceptada: sólo RD$ (DOP) y US$ (USD).')).toBeTruthy();
    expect((screen.getByLabelText('US$ (dólares)') as HTMLInputElement).checked).toBe(false);
  });

  it('al guardar se invalidan las reglas que usan las otras pantallas', async () => {
    const { client } = page();
    await loaded();
    client.setQueryData(['constructora', 'rules'], { allocate_oldest_first: true });
    fireEvent.change(screen.getByLabelText('De dónde sale la tasa'), { target: { value: 'sell' } });
    save('Monedas y tasa');
    await waitFor(() => expect(client.getQueryState(['constructora', 'rules'])?.isInvalidated).toBe(true));
  });
});

describe('Tasa de hoy', () => {
  it('muestra la tasa de hoy con su origen y el crédito', async () => {
    page();
    const sec = await screen.findByRole('region', { name: 'Tasa de hoy' });
    expect(await within(sec).findByText('RD$ 62.8500')).toBeTruthy();
    expect(within(sec).getByText('RD$ 62.5000')).toBeTruthy();
    expect(within(sec).getByText(/automática/i)).toBeTruthy();
    expect(within(sec).getByText('Tasa: Divisa')).toBeTruthy();
  });

  it('sin tasa de hoy lo dice', async () => {
    vi.mocked(constructoraAPI.todayRate).mockResolvedValue({ rate: null });
    page();
    expect(await screen.findByText(/no hay tasa para hoy/i)).toBeTruthy();
  });

  it('«Poner la tasa» manda compra y venta con 4 decimales', async () => {
    page();
    await loaded();
    const sec = region('Tasa de hoy');
    fireEvent.change(within(sec).getByLabelText('Compra'), { target: { value: '62.5' } });
    fireEvent.change(within(sec).getByLabelText('Venta'), { target: { value: '62.85' } });
    fireEvent.click(within(sec).getByRole('button', { name: 'Poner la tasa' }));
    await waitFor(() => expect(constructoraAPI.setRate).toHaveBeenCalledWith({ buy: '62.5000', sell: '62.8500' }));
  });

  it('rechaza en el cliente una tasa en cero, con letras o con más de 4 decimales', async () => {
    page();
    await loaded();
    const sec = region('Tasa de hoy');
    const put = (buy: string, sell: string) => {
      fireEvent.change(within(sec).getByLabelText('Compra'), { target: { value: buy } });
      fireEvent.change(within(sec).getByLabelText('Venta'), { target: { value: sell } });
      fireEvent.click(within(sec).getByRole('button', { name: 'Poner la tasa' }));
    };
    put('0', '62.85');
    put('abc', '62.85');
    put('62.5', '62.12345');
    expect(constructoraAPI.setRate).not.toHaveBeenCalled();
    expect(within(sec).getAllByRole('alert').length).toBeGreaterThan(0);
  });

  it('un 400 del servidor se ve bajo el campo', async () => {
    vi.mocked(constructoraAPI.setRate).mockRejectedValue(bad({ sell: ['Debe ser mayor que 0.'] }));
    page();
    await loaded();
    const sec = region('Tasa de hoy');
    fireEvent.change(within(sec).getByLabelText('Compra'), { target: { value: '62' } });
    fireEvent.change(within(sec).getByLabelText('Venta'), { target: { value: '63' } });
    fireEvent.click(within(sec).getByRole('button', { name: 'Poner la tasa' }));
    expect(await within(sec).findByText('Debe ser mayor que 0.')).toBeTruthy();
  });

  it('lista las tasas manuales en una tabla ordenable', async () => {
    page();
    const sec = await screen.findByRole('region', { name: 'Tasa de hoy' });
    expect(await within(sec).findByText('62.4000')).toBeTruthy();
    expect(within(sec).getByRole('button', { name: /Día/ })).toBeTruthy();
  });
});

describe('Reglas de las ventas', () => {
  it('cambiar los días de bloqueo manda sólo ese campo', async () => {
    page();
    await loaded();
    fireEvent.change(screen.getByLabelText('Días de bloqueo de una separación'), { target: { value: '15' } });
    save('Reglas de las ventas');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ hold_days: 15 }));
    // Antes era 0 (no vencía): se pregunta primero a cuántas separaciones les caería el bloqueo.
    expect(constructoraAPI.holdImpact).toHaveBeenCalledWith(15);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  describe('encender o acortar el bloqueo avisa de las separaciones que se cancelarían', () => {
    const hold = () => screen.getByLabelText('Días de bloqueo de una separación');
    const MSG = 'Hay 3 separaciones sin pago con más de 15 días. Se cancelarán solas en la corrida de mañana a las 6:00 a. m. y sus unidades volverán a estar disponibles.';

    it('con separaciones afectadas pide confirmación; al confirmar guarda', async () => {
      vi.mocked(constructoraAPI.holdImpact).mockResolvedValue({ count: 3 });
      page();
      await loaded();
      fireEvent.change(hold(), { target: { value: '15' } });
      save('Reglas de las ventas');
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText(MSG)).toBeTruthy();
      expect(constructoraAPI.patchSettings).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar de todos modos' }));
      await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ hold_days: 15 }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    });

    it('cancelar la confirmación no guarda y deja lo escrito', async () => {
      vi.mocked(constructoraAPI.holdImpact).mockResolvedValue({ count: 3 });
      page();
      await loaded();
      fireEvent.change(hold(), { target: { value: '15' } });
      save('Reglas de las ventas');
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(constructoraAPI.patchSettings).not.toHaveBeenCalled();
      expect((hold() as HTMLInputElement).value).toBe('15');
    });

    it('una sola separación y un solo día van en singular', async () => {
      vi.mocked(constructoraAPI.holdImpact).mockResolvedValue({ count: 1 });
      page();
      await loaded();
      fireEvent.change(hold(), { target: { value: '1' } });
      save('Reglas de las ventas');
      expect(await screen.findByText('Hay 1 separación sin pago con más de 1 día. Se cancelará sola en la corrida de mañana a las 6:00 a. m. y su unidad volverá a estar disponible.')).toBeTruthy();
    });

    it('acortar los días también pregunta; alargarlos o ponerlos en 0 no', async () => {
      vi.mocked(constructoraAPI.getSettings).mockResolvedValue(settings({ hold_days: 30 }));
      page();
      await loaded();
      await waitFor(() => expect((hold() as HTMLInputElement).value).toBe('30'));
      fireEvent.change(hold(), { target: { value: '45' } });
      save('Reglas de las ventas');
      await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ hold_days: 45 }));
      expect(constructoraAPI.holdImpact).not.toHaveBeenCalled();
    });

    it('poner 0 (no vence) no pregunta', async () => {
      vi.mocked(constructoraAPI.getSettings).mockResolvedValue(settings({ hold_days: 30 }));
      page();
      await loaded();
      await waitFor(() => expect((hold() as HTMLInputElement).value).toBe('30'));
      fireEvent.change(hold(), { target: { value: '0' } });
      save('Reglas de las ventas');
      await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ hold_days: 0 }));
      expect(constructoraAPI.holdImpact).not.toHaveBeenCalled();
    });

    it('de 30 a 10 pregunta con los días nuevos', async () => {
      vi.mocked(constructoraAPI.getSettings).mockResolvedValue(settings({ hold_days: 30 }));
      page();
      await loaded();
      await waitFor(() => expect((hold() as HTMLInputElement).value).toBe('30'));
      fireEvent.change(hold(), { target: { value: '10' } });
      save('Reglas de las ventas');
      await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ hold_days: 10 }));
      expect(constructoraAPI.holdImpact).toHaveBeenCalledWith(10);
    });

    it('si la consulta falla no se guarda nada y se dice', async () => {
      vi.mocked(constructoraAPI.holdImpact).mockRejectedValue(bad({ detail: 'Error interno.' }, 500));
      page();
      await loaded();
      fireEvent.change(hold(), { target: { value: '15' } });
      fireEvent.click(screen.getByLabelText('Reacomodar el plan pide un motivo'));
      save('Reglas de las ventas');
      expect(await within(region('Reglas de las ventas')).findByText(/No se pudo consultar cuántas separaciones se cancelarían\. No se guardó nada\./)).toBeTruthy();
      expect(constructoraAPI.patchSettings).not.toHaveBeenCalled();
      expect((hold() as HTMLInputElement).value).toBe('15');
    });

    it('doble clic en «Guardar» mientras se consulta: una sola consulta y un solo guardado', async () => {
      let resolve!: (v: { count: number }) => void;
      vi.mocked(constructoraAPI.holdImpact).mockReturnValue(new Promise((r) => { resolve = r; }));
      page();
      await loaded();
      fireEvent.change(hold(), { target: { value: '15' } });
      save('Reglas de las ventas');
      fireEvent.click(within(region('Reglas de las ventas')).getByRole('button', { name: /Guarda/ }));
      resolve({ count: 0 });
      await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledTimes(1));
      expect(constructoraAPI.holdImpact).toHaveBeenCalledTimes(1);
    });
  });

  it('explica que 0 no vence y que sólo se liberan las separaciones sin pago', async () => {
    page();
    await loaded();
    const sec = region('Reglas de las ventas');
    expect(within(sec).getByText(/0 = no vence/)).toBeTruthy();
    expect(within(sec).getByText(/sin ningún pago/i)).toBeTruthy();
  });

  it('rechaza en el cliente días negativos o con decimales', async () => {
    page();
    await loaded();
    const input = screen.getByLabelText('Días de bloqueo de una separación');
    fireEvent.change(input, { target: { value: '-1' } });
    save('Reglas de las ventas');
    expect((await screen.findAllByText(/entero entre 0 y 90/i)).length).toBeGreaterThan(0);
    fireEvent.change(input, { target: { value: '1.5' } });
    save('Reglas de las ventas');
    expect(constructoraAPI.patchSettings).not.toHaveBeenCalled();
  });

  it('un 400 de días de bloqueo se ve bajo el campo y no se pierde lo escrito', async () => {
    vi.mocked(constructoraAPI.patchSettings).mockRejectedValue(bad({ hold_days: ['Asegúrese de que este valor sea menor o igual a 90.'] }));
    page();
    await loaded();
    fireEvent.change(screen.getByLabelText('Días de bloqueo de una separación'), { target: { value: '15' } });
    save('Reglas de las ventas');
    expect(await screen.findByText('Asegúrese de que este valor sea menor o igual a 90.')).toBeTruthy();
    expect((screen.getByLabelText('Días de bloqueo de una separación') as HTMLInputElement).value).toBe('15');
  });

  it('«pide código» explica que hace falta un dueño o administrador con 2FA y lo manda al guardar', async () => {
    page();
    await loaded();
    expect(screen.queryByText(/dueño o administrador con 2FA/i)).toBeNull();
    fireEvent.click(screen.getByLabelText('Cancelar una venta pide código'));
    fireEvent.click(screen.getByLabelText('Pagar una comisión pide código'));
    expect(screen.getAllByText(/dueño o administrador con 2FA configurada/i).length).toBe(2);
    save('Reglas de las ventas');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ cancel_requires_totp: true, commission_pay_requires_totp: true }));
  });

  it('aplicar al vencimiento más viejo y motivo del reacomodo', async () => {
    page();
    await loaded();
    fireEvent.click(screen.getByLabelText('Aplicar cada pago al vencimiento más viejo'));
    fireEvent.click(screen.getByLabelText('Reacomodar el plan pide un motivo'));
    save('Reglas de las ventas');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ allocate_oldest_first: false, replan_requires_reason: false }));
  });

  it('«Cobrar interés o mora» queda apagado, fijo y «No disponible»; no manda nada', async () => {
    page();
    await loaded();
    const mora = screen.getByLabelText('Cobrar interés o mora') as HTMLInputElement;
    expect(mora.checked).toBe(false);
    expect(mora.disabled).toBe(true);
    expect(within(region('Reglas de las ventas')).getByText('No disponible')).toBeTruthy();
    fireEvent.click(mora);
    expect(within(region('Reglas de las ventas')).getByRole('button', { name: 'Guardar cambios' }).hasAttribute('disabled')).toBe(true);
  });

  it('el recordatorio: los días sólo se editan encendido, y se mencionan WhatsApp y el correo', async () => {
    page();
    await loaded();
    const days = screen.getByLabelText('Días antes del vencimiento') as HTMLInputElement;
    expect(days.disabled).toBe(true);
    expect(within(region('Reglas de las ventas')).getByText(/plantilla aprobada/i)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Enviar recordatorio de vencimiento'));
    expect(days.disabled).toBe(false);
    fireEvent.change(days, { target: { value: '5' } });
    save('Reglas de las ventas');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ reminder_enabled: true, reminder_days: 5 }));
  });

  it('los días del recordatorio van de 1 a 15', async () => {
    vi.mocked(constructoraAPI.getSettings).mockResolvedValue(settings({ reminder_enabled: true }));
    page();
    await loaded();
    fireEvent.change(screen.getByLabelText('Días antes del vencimiento'), { target: { value: '16' } });
    save('Reglas de las ventas');
    expect((await screen.findAllByText(/entero entre 1 y 15/i)).length).toBeGreaterThan(0);
    expect(constructoraAPI.patchSettings).not.toHaveBeenCalled();
  });

  it('no manda dos peticiones con doble clic', async () => {
    let resolve!: (v: ConstructoraSettings) => void;
    vi.mocked(constructoraAPI.patchSettings).mockReturnValue(new Promise((r) => { resolve = r; }));
    page();
    await loaded();
    fireEvent.change(screen.getByLabelText('Días de bloqueo de una separación'), { target: { value: '9' } });
    save('Reglas de las ventas');
    const busy = within(region('Reglas de las ventas')).getByRole('button', { name: 'Guardando…' }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledTimes(1));
    resolve(settings({ hold_days: 9 }));
  });
});

describe('Promesa de compraventa', () => {
  it('muestra siempre el aviso de modelo', async () => {
    page();
    await loaded();
    expect(within(region('Promesa de compraventa')).getByText(/Modelo — revisar con su abogado/)).toBeTruthy();
  });

  it('«Ver ejemplo» abre el PDF con el texto que se está editando, sin guardar', async () => {
    vi.mocked(openPdf).mockResolvedValue(undefined);
    page();
    await loaded();
    const sec = region('Promesa de compraventa');
    fireEvent.change(within(sec).getByLabelText('Cláusulas de la promesa'), { target: { value: 'PRIMERA: borrador sin guardar.' } });
    fireEvent.click(within(sec).getByRole('button', { name: 'Ver ejemplo' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/settings/promise-preview/', { promise_clauses: 'PRIMERA: borrador sin guardar.' }));
    expect(constructoraAPI.patchSettings).not.toHaveBeenCalled();
  });

  it('doble clic en «Ver ejemplo» abre una sola pestaña', async () => {
    let resolve!: () => void;
    vi.mocked(openPdf).mockReturnValue(new Promise<void>((r) => { resolve = r; }));
    page();
    await loaded();
    const button = within(region('Promesa de compraventa')).getByRole('button', { name: 'Ver ejemplo' });
    fireEvent.click(button);
    fireEvent.click(button);
    resolve();
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    expect(openPdf).toHaveBeenCalledTimes(1);
  });

  it('«Ver ejemplo» sin texto manda vacío (cláusulas modelo) y un error se avisa', async () => {
    vi.mocked(openPdf).mockRejectedValue(new Error('No se pudo obtener el PDF. Intenta de nuevo.'));
    page();
    await loaded();
    fireEvent.click(within(region('Promesa de compraventa')).getByRole('button', { name: 'Ver ejemplo' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/settings/promise-preview/', { promise_clauses: '' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No se pudo obtener el PDF. Intenta de nuevo.'));
  });

  it('guarda las cláusulas y el aviso sigue ahí', async () => {
    page();
    await loaded();
    const sec = region('Promesa de compraventa');
    fireEvent.change(within(sec).getByLabelText('Cláusulas de la promesa'), { target: { value: 'PRIMERA: el precio.\nSEGUNDA: la entrega.' } });
    save('Promesa de compraventa');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ promise_clauses: 'PRIMERA: el precio.\nSEGUNDA: la entrega.' }));
    expect(within(sec).getByText(/Modelo — revisar con su abogado/)).toBeTruthy();
  });

  it('vacío significa «cláusulas modelo» y lo dice', async () => {
    page();
    await loaded();
    expect(within(region('Promesa de compraventa')).getByText(/vacío/i)).toBeTruthy();
  });
});

describe('Página web y API pública', () => {
  it('la clave se ve enmascarada hasta pulsar «Mostrar»', async () => {
    page();
    await loaded();
    const sec = region('Página web y API pública');
    expect(within(sec).queryByText(KEY)).toBeNull();
    expect(within(sec).getByText(/pk_live_•+cdef/)).toBeTruthy();
    fireEvent.click(within(sec).getByRole('button', { name: 'Mostrar' }));
    expect(within(sec).getByText(KEY)).toBeTruthy();
    expect(within(sec).getByRole('button', { name: 'Ocultar' })).toBeTruthy();
  });

  it('«Copiar» copia la clave completa y el aviso no la lleva', async () => {
    page();
    await loaded();
    fireEvent.click(within(region('Página web y API pública')).getByRole('button', { name: 'Copiar' }));
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith(KEY));
    expect(JSON.stringify(vi.mocked(toast.success).mock.calls)).not.toContain('pk_live_');
  });

  it('«Rotar clave» pide confirmación y luego muestra la clave nueva', async () => {
    page();
    await loaded();
    const sec = region('Página web y API pública');
    fireEvent.click(within(sec).getByRole('button', { name: 'Rotar clave' }));
    expect(await screen.findByText(/La clave anterior deja de funcionar al instante/)).toBeTruthy();
    expect(constructoraAPI.rotateKey).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Rotar la clave' }));
    await waitFor(() => expect(constructoraAPI.rotateKey).toHaveBeenCalledTimes(1));
    expect(await within(sec).findByText(NEW_KEY)).toBeTruthy();
    expect(JSON.stringify(vi.mocked(toast.success).mock.calls)).not.toContain('pk_live_');
  });

  it('tras rotar, «Clave nueva: pásasela a tu programador» se queda aunque lleguen los datos nuevos, hasta cerrarlo', async () => {
    const { client } = page();
    await loaded();
    const sec = region('Página web y API pública');
    expect(within(sec).queryByText(/Clave nueva: pásasela a tu programador/)).toBeNull();
    vi.mocked(constructoraAPI.rotateKey).mockImplementation(async () => {
      // Como el servidor: desde la rotación, `settings/` ya devuelve la clave nueva y su fecha.
      vi.mocked(constructoraAPI.getSettings).mockResolvedValue(settings({ public_key: NEW_KEY, public_key_rotated_at: '2026-04-10T15:00:00Z' }));
      return { public_key: NEW_KEY };
    });
    fireEvent.click(within(sec).getByRole('button', { name: 'Rotar clave' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rotar la clave' }));
    expect(await within(sec).findByText(NEW_KEY)).toBeTruthy();
    await client.invalidateQueries({ queryKey: ['constructora', 'settings'] });
    await waitFor(() => expect(vi.mocked(constructoraAPI.getSettings).mock.calls.length).toBeGreaterThan(1));
    const notice = await within(sec).findByText(/Clave nueva: pásasela a tu programador/);
    expect(within(sec).getByText(NEW_KEY)).toBeTruthy();
    fireEvent.click(within(notice.closest('[role="status"]') as HTMLElement).getByRole('button', { name: 'Cerrar' }));
    expect(within(sec).queryByText(/Clave nueva: pásasela a tu programador/)).toBeNull();
    expect(within(sec).getByText(/Última rotación/)).toBeTruthy();
  });

  it('cancelar la confirmación no rota nada', async () => {
    page();
    await loaded();
    fireEvent.click(within(region('Página web y API pública')).getByRole('button', { name: 'Rotar clave' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));
    expect(constructoraAPI.rotateKey).not.toHaveBeenCalled();
  });

  it('un error al rotar se muestra y la clave no cambia', async () => {
    vi.mocked(constructoraAPI.rotateKey).mockRejectedValue(bad({ detail: 'No se pudo rotar.' }, 500));
    page();
    await loaded();
    const sec = region('Página web y API pública');
    fireEvent.click(within(sec).getByRole('button', { name: 'Rotar clave' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rotar la clave' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    fireEvent.click(within(sec).getByRole('button', { name: 'Mostrar' }));
    expect(within(sec).getByText(KEY)).toBeTruthy();
  });

  it('los orígenes van uno por línea y se manda sólo `allowed_origins`', async () => {
    page();
    await loaded();
    const sec = region('Página web y API pública');
    fireEvent.change(within(sec).getByLabelText('Páginas que pueden usar la clave'), { target: { value: 'https://martinsa.com.do\nhttps://www.martinsa.com.do\n\n' } });
    save('Página web y API pública');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ allowed_origins: ['https://martinsa.com.do', 'https://www.martinsa.com.do'] }));
  });

  it('un 400 de los orígenes se ve bajo la lista', async () => {
    vi.mocked(constructoraAPI.patchSettings).mockRejectedValue(bad({ allowed_origins: ["Origen inválido: 'martinsa'. Use http(s)://dominio[:puerto], sin ruta ni comodines."] }));
    page();
    await loaded();
    const sec = region('Página web y API pública');
    fireEvent.change(within(sec).getByLabelText('Páginas que pueden usar la clave'), { target: { value: 'martinsa' } });
    save('Página web y API pública');
    expect(await within(sec).findByText(/Origen inválido/)).toBeTruthy();
    expect((within(sec).getByLabelText('Páginas que pueden usar la clave') as HTMLTextAreaElement).value).toBe('martinsa');
  });

  it('más de 20 orígenes no se mandan', async () => {
    page();
    await loaded();
    const sec = region('Página web y API pública');
    const many = Array.from({ length: 21 }, (_, i) => `https://s${i}.martinsa.com.do`).join('\n');
    fireEvent.change(within(sec).getByLabelText('Páginas que pueden usar la clave'), { target: { value: many } });
    save('Página web y API pública');
    expect(await within(sec).findByText(/como máximo 20/i)).toBeTruthy();
    expect(constructoraAPI.patchSettings).not.toHaveBeenCalled();
  });

  it('«Copiar link de disponibilidad» arma el link con la clave', async () => {
    page();
    await loaded();
    fireEvent.click(within(region('Página web y API pública')).getByRole('button', { name: 'Copiar link de disponibilidad' }));
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith(`${window.location.origin}/disponibilidad?key=${KEY}`));
  });

  it('nunca muestra la clave de Divisa', async () => {
    const { container } = page();
    await loaded();
    expect(container.textContent).not.toMatch(/DIVISA_API_KEY/);
  });
});

describe('Equipo que recibe las solicitudes', () => {
  it('manda correos y teléfonos cambiados, uno por línea', async () => {
    page();
    await loaded();
    const sec = region('Equipo que recibe las solicitudes');
    fireEvent.change(within(sec).getByLabelText('Correos'), { target: { value: 'ventas@martinsa.com.do\nyuli@martinsa.com.do' } });
    save('Equipo que recibe las solicitudes');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ inquiry_emails: ['ventas@martinsa.com.do', 'yuli@martinsa.com.do'] }));
  });

  it('un 400 de un correo se ve bajo la lista con el valor que falló', async () => {
    vi.mocked(constructoraAPI.patchSettings).mockRejectedValue(bad({ inquiry_emails: { 1: ['Introduzca una dirección de correo electrónico válida.'] } }));
    page();
    await loaded();
    const sec = region('Equipo que recibe las solicitudes');
    fireEvent.change(within(sec).getByLabelText('Correos'), { target: { value: 'a@b.com\nmalo' } });
    save('Equipo que recibe las solicitudes');
    expect(await within(sec).findByText('“malo”: Introduzca una dirección de correo electrónico válida.')).toBeTruthy();
  });

  it('máximo 10 teléfonos', async () => {
    page();
    await loaded();
    const sec = region('Equipo que recibe las solicitudes');
    const many = Array.from({ length: 11 }, (_, i) => `809-555-01${String(i).padStart(2, '0')}`).join('\n');
    fireEvent.change(within(sec).getByLabelText('Teléfonos'), { target: { value: many } });
    save('Equipo que recibe las solicitudes');
    expect(await within(sec).findByText(/como máximo 10/i)).toBeTruthy();
    expect(constructoraAPI.patchSettings).not.toHaveBeenCalled();
  });

  it('«Agregar del equipo» suma el correo de un usuario a la lista', async () => {
    page();
    await loaded();
    const sec = region('Equipo que recibe las solicitudes');
    const pick = await within(sec).findByLabelText('Agregar del equipo');
    await within(sec).findByRole('option', { name: /Yuli Peña/ });
    fireEvent.change(pick, { target: { value: 'yuli@martinsa.com.do' } });
    expect((within(sec).getByLabelText('Correos') as HTMLTextAreaElement).value).toBe('ventas@martinsa.com.do\nyuli@martinsa.com.do');
  });
});

describe('Vendedores', () => {
  it('lista los vendedores con su tipo', async () => {
    page();
    const sec = await screen.findByRole('region', { name: 'Vendedores' });
    expect(await within(sec).findByText('Carlos Tejada')).toBeTruthy();
    expect(within(sec).getByText('Ana Externa')).toBeTruthy();
    expect(within(sec).getByText('Corredora')).toBeTruthy();
  });

  it('cambia el tipo y las notas con PUT', async () => {
    page();
    const sec = await screen.findByRole('region', { name: 'Vendedores' });
    fireEvent.click(await within(sec).findByRole('button', { name: 'Editar Carlos Tejada' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Tipo'), { target: { value: 'externo' } });
    fireEvent.change(within(dialog).getByLabelText('Notas'), { target: { value: 'Corredor independiente' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(constructoraAPI.putSeller).toHaveBeenCalledWith(7, {
      kind: 'externo', notes: 'Corredor independiente', id_type: '', id_number: '', phone: '', address: '',
      bank_name: '', bank_account_type: '', bank_account_number: '',
    }));
  });

  it('guarda la ficha completa: documento, teléfono, dirección y cuenta', async () => {
    page();
    const sec = await screen.findByRole('region', { name: 'Vendedores' });
    fireEvent.click(await within(sec).findByRole('button', { name: 'Editar Carlos Tejada' }));
    const dialog = await screen.findByRole('dialog');
    const fill = (label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
    fill('Documento', 'cedula');
    fill('Número de documento', ' 031-0123456-7 ');
    fill('Teléfono', '809-555-0101');
    fill('Dirección', 'Calle 5 #12, Santiago');
    fill('Banco', 'Banco Popular');
    fill('Tipo de cuenta', 'ahorros');
    fill('Número de cuenta', '790123456');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(constructoraAPI.putSeller).toHaveBeenCalledWith(7, {
      kind: 'oficina', notes: '', id_type: 'cedula', id_number: '031-0123456-7', phone: '809-555-0101',
      address: 'Calle 5 #12, Santiago', bank_name: 'Banco Popular', bank_account_type: 'ahorros', bank_account_number: '790123456',
    }));
  });

  it('un 400 de las notas se ve en el diálogo', async () => {
    vi.mocked(constructoraAPI.putSeller).mockRejectedValue(bad({ notes: ['Asegúrese de que este campo no tenga más de 255 caracteres.'] }));
    page();
    const sec = await screen.findByRole('region', { name: 'Vendedores' });
    fireEvent.click(await within(sec).findByRole('button', { name: 'Editar Carlos Tejada' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    expect(await within(dialog).findByText(/no tenga más de 255/)).toBeTruthy();
  });
});

describe('Reglas por proyecto', () => {
  const card = async () => within(await screen.findByRole('article', { name: 'Residencial Gabriel III' }));

  it('manda sólo los campos que cambiaron', async () => {
    page();
    const p = await card();
    fireEvent.click(p.getByLabelText('Publicar el precio'));
    fireEvent.click(p.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(constructoraAPI.patchProject).toHaveBeenCalledWith('p1', { publish_price: false }));
  });

  it('comisión activa sin tipo: el error del servidor sale bajo el campo y nada se pierde', async () => {
    vi.mocked(constructoraAPI.patchProject).mockRejectedValue(bad({ commission_type: ['Indica el tipo de comisión.'], commission_value: ['Indica el valor de la comisión.'] }));
    page();
    const p = await card();
    fireEvent.click(p.getByLabelText('Comisión activa'));
    fireEvent.click(p.getByRole('button', { name: 'Guardar cambios' }));
    expect(await p.findByText('Indica el tipo de comisión.')).toBeTruthy();
    expect(p.getByText('Indica el valor de la comisión.')).toBeTruthy();
    expect((p.getByLabelText('Comisión activa') as HTMLInputElement).checked).toBe(true);
    expect(constructoraAPI.patchProject).toHaveBeenCalledWith('p1', { commission_enabled: true });
  });

  it('configura la comisión completa', async () => {
    page();
    const p = await card();
    fireEvent.click(p.getByLabelText('Comisión activa'));
    fireEvent.change(p.getByLabelText('Tipo de comisión'), { target: { value: 'porcentaje' } });
    fireEvent.change(p.getByLabelText('Valor de la comisión'), { target: { value: '2' } });
    fireEvent.change(p.getByLabelText('Cuándo se gana'), { target: { value: 'al_firmar' } });
    fireEvent.change(p.getByLabelText('Canal del aviso'), { target: { value: 'email' } });
    fireEvent.click(p.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(constructoraAPI.patchProject).toHaveBeenCalledWith('p1', {
      commission_enabled: true, commission_type: 'porcentaje', commission_value: '2', commission_earned_on: 'al_firmar', notify_channel: 'email',
    }));
  });

  it('el valor de la comisión debe ser un número positivo', async () => {
    page();
    const p = await card();
    fireEvent.change(p.getByLabelText('Valor de la comisión'), { target: { value: 'dos' } });
    fireEvent.click(p.getByRole('button', { name: 'Guardar cambios' }));
    expect(await p.findByText(/número mayor que 0/i)).toBeTruthy();
    expect(constructoraAPI.patchProject).not.toHaveBeenCalled();
  });

  it('un 403 se explica sin saltar y deja el formulario', async () => {
    vi.mocked(constructoraAPI.patchProject).mockRejectedValue(bad({ detail: 'No tienes permiso.' }, 403));
    page();
    const p = await card();
    fireEvent.click(p.getByLabelText('Publicar el precio'));
    fireEvent.click(p.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No tienes permiso.'));
    expect((p.getByLabelText('Publicar el precio') as HTMLInputElement).checked).toBe(false);
  });
});

describe('Cuentas de banco', () => {
  it('lista las cuentas con la moneda en RD$/US$', async () => {
    page();
    const sec = await screen.findByRole('region', { name: 'Cuentas de banco' });
    expect(await within(sec).findByText('Banco Popular')).toBeTruthy();
    expect(within(sec).getByText('US$')).toBeTruthy();
    expect(within(sec).getByText('···1234')).toBeTruthy();
  });

  it('últimos 4 con letras se rechaza en el cliente', async () => {
    page();
    const sec = await screen.findByRole('region', { name: 'Cuentas de banco' });
    fireEvent.click(await within(sec).findByRole('button', { name: 'Nueva cuenta' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Banco'), { target: { value: 'BHD' } });
    fireEvent.change(within(dialog).getByLabelText('Nombre de la cuenta'), { target: { value: 'Operativa' } });
    fireEvent.change(within(dialog).getByLabelText('Últimos 4 dígitos'), { target: { value: '12ab' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar cuenta' }));
    expect(await within(dialog).findByText('Deben ser exactamente 4 dígitos.')).toBeTruthy();
    expect(bankAccountsAPI.create).not.toHaveBeenCalled();
  });

  it('crea una cuenta', async () => {
    page();
    const sec = await screen.findByRole('region', { name: 'Cuentas de banco' });
    fireEvent.click(await within(sec).findByRole('button', { name: 'Nueva cuenta' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Banco'), { target: { value: 'BHD' } });
    fireEvent.change(within(dialog).getByLabelText('Nombre de la cuenta'), { target: { value: 'Operativa' } });
    fireEvent.change(within(dialog).getByLabelText('Últimos 4 dígitos'), { target: { value: '9876' } });
    fireEvent.change(within(dialog).getByLabelText('Moneda'), { target: { value: 'DOP' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar cuenta' }));
    await waitFor(() => expect(bankAccountsAPI.create).toHaveBeenCalledWith({
      bank_name: 'BHD', name: 'Operativa', number_last4: '9876', currency: 'DOP', is_active: true,
    }));
  });

  it('edita una cuenta mandando sólo lo que cambió y puede desactivarla', async () => {
    page();
    const sec = await screen.findByRole('region', { name: 'Cuentas de banco' });
    fireEvent.click(await within(sec).findByRole('button', { name: 'Editar Banco Popular · Cuenta US$' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText('Cuenta activa'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar cuenta' }));
    await waitFor(() => expect(bankAccountsAPI.update).toHaveBeenCalledWith('b1', { is_active: false }));
  });

  it('un 400 del servidor se ve bajo el campo', async () => {
    vi.mocked(bankAccountsAPI.create).mockRejectedValue(bad({ bank_name: ['Este campo es requerido.'] }));
    page();
    const sec = await screen.findByRole('region', { name: 'Cuentas de banco' });
    fireEvent.click(await within(sec).findByRole('button', { name: 'Nueva cuenta' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Banco'), { target: { value: 'X' } });
    fireEvent.change(within(dialog).getByLabelText('Nombre de la cuenta'), { target: { value: 'Y' } });
    fireEvent.change(within(dialog).getByLabelText('Últimos 4 dígitos'), { target: { value: '1111' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar cuenta' }));
    expect(await within(dialog).findByText('Este campo es requerido.')).toBeTruthy();
  });
});


describe('Sin pisar cambios ajenos ni quedar sucia', () => {
  it('un campo que otro administrador cambió no se manda al guardar otro campo', async () => {
    vi.mocked(constructoraAPI.getSettings).mockResolvedValueOnce(settings({ hold_days: 0 })).mockResolvedValue(settings({ hold_days: 5 }));
    vi.mocked(constructoraAPI.patchSettings).mockImplementation(async (body) => settings({ hold_days: 5, ...(body as Partial<ConstructoraSettings>) }));
    const { client } = page();
    await loaded();
    await client.invalidateQueries({ queryKey: ['constructora', 'settings'] });
    await waitFor(() => expect((screen.getByLabelText('Días de bloqueo de una separación') as HTMLInputElement).value).toBe('5'));
    fireEvent.click(screen.getByLabelText('Enviar recordatorio de vencimiento'));
    fireEvent.change(screen.getByLabelText('Días antes del vencimiento'), { target: { value: '7' } });
    save('Reglas de las ventas');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ reminder_enabled: true, reminder_days: 7 }));
    expect((screen.getByLabelText('Días de bloqueo de una separación') as HTMLInputElement).value).toBe('5');
  });

  it('lo que el usuario ya tocó no se pierde cuando llegan datos nuevos', async () => {
    vi.mocked(constructoraAPI.getSettings).mockResolvedValueOnce(settings({ hold_days: 0 })).mockResolvedValue(settings({ hold_days: 5 }));
    const { client } = page();
    await loaded();
    fireEvent.change(screen.getByLabelText('Días de bloqueo de una separación'), { target: { value: '9' } });
    await client.invalidateQueries({ queryKey: ['constructora', 'settings'] });
    save('Reglas de las ventas');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ hold_days: 9 }));
  });

  it('si el servidor normaliza lo guardado, el formulario muestra eso y «Guardar» queda apagado', async () => {
    let current = settings({ allowed_origins: [] });
    vi.mocked(constructoraAPI.getSettings).mockImplementation(async () => current);
    vi.mocked(constructoraAPI.patchSettings).mockImplementation(async () => {
      current = settings({ allowed_origins: ['https://martinsa.com.do'] });
      return current;
    });
    page();
    await loaded();
    const sec = region('Página web y API pública');
    fireEvent.change(within(sec).getByLabelText('Páginas que pueden usar la clave'), { target: { value: 'HTTPS://Martinsa.com.do/\nhttps://martinsa.com.do' } });
    save('Página web y API pública');
    await waitFor(() => expect((within(sec).getByLabelText('Páginas que pueden usar la clave') as HTMLTextAreaElement).value).toBe('https://martinsa.com.do'));
    expect((within(sec).getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('«07» guardado como 7 en los días tampoco deja el botón encendido', async () => {
    vi.mocked(constructoraAPI.patchSettings).mockImplementation(async () => settings({ hold_days: 7 }));
    vi.mocked(constructoraAPI.getSettings).mockResolvedValueOnce(settings()).mockResolvedValue(settings({ hold_days: 7 }));
    page();
    await loaded();
    fireEvent.change(screen.getByLabelText('Días de bloqueo de una separación'), { target: { value: '07' } });
    save('Reglas de las ventas');
    await waitFor(() => expect((screen.getByLabelText('Días de bloqueo de una separación') as HTMLInputElement).value).toBe('7'));
    expect((within(region('Reglas de las ventas')).getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('las reglas de un proyecto también se rebasan y se normalizan tras guardar', async () => {
    vi.mocked(constructoraAPI.patchProject).mockResolvedValue({ ...project, publish_price: false, commission_enabled: true, commission_type: 'fijo', commission_value: '1500.00', commission_earned_on: 'manual' });
    page();
    const p = within(await screen.findByRole('article', { name: 'Residencial Gabriel III' }));
    fireEvent.click(p.getByLabelText('Comisión activa'));
    fireEvent.change(p.getByLabelText('Tipo de comisión'), { target: { value: 'fijo' } });
    fireEvent.change(p.getByLabelText('Valor de la comisión'), { target: { value: '1500' } });
    fireEvent.change(p.getByLabelText('Cuándo se gana'), { target: { value: 'manual' } });
    fireEvent.click(p.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect((p.getByLabelText('Valor de la comisión') as HTMLInputElement).value).toBe('1500.00'));
    expect((p.getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Ajustes menores', () => {
  it('rotar dos veces seguidas desde la confirmación rota una sola vez', async () => {
    page();
    await loaded();
    fireEvent.click(within(region('Página web y API pública')).getByRole('button', { name: 'Rotar clave' }));
    const confirm = await screen.findByRole('button', { name: 'Rotar la clave' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(constructoraAPI.rotateKey).toHaveBeenCalledTimes(1));
  });

  it('una rotación hecha por otra persona después no queda tapada por la clave recién rotada', async () => {
    const OTHER = 'pk_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const { client } = page();
    await loaded();
    const sec = region('Página web y API pública');
    fireEvent.click(within(sec).getByRole('button', { name: 'Rotar clave' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rotar la clave' }));
    expect(await within(sec).findByText(NEW_KEY)).toBeTruthy();
    vi.mocked(constructoraAPI.getSettings).mockResolvedValue(settings({ public_key: NEW_KEY }));
    await client.invalidateQueries({ queryKey: ['constructora', 'settings'] });
    vi.mocked(constructoraAPI.getSettings).mockResolvedValue(settings({ public_key: OTHER }));
    await client.invalidateQueries({ queryKey: ['constructora', 'settings'] });
    await waitFor(() => expect(within(sec).getByText(OTHER)).toBeTruthy());
  });

  it('tasa a mano: acepta coma decimal, rechaza «1.234,5» y avisa que reemplaza la de hoy', async () => {
    page();
    await loaded();
    const sec = region('Tasa de hoy');
    expect(within(sec).getByText('Si ya hay una tasa puesta a mano para hoy, se reemplaza.')).toBeTruthy();
    const put = (buy: string, sell: string) => {
      fireEvent.change(within(sec).getByLabelText('Compra'), { target: { value: buy } });
      fireEvent.change(within(sec).getByLabelText('Venta'), { target: { value: sell } });
      fireEvent.click(within(sec).getByRole('button', { name: 'Poner la tasa' }));
    };
    put('1.234,5', '62.85');
    expect(constructoraAPI.setRate).not.toHaveBeenCalled();
    put('62,5', '62.8500');
    await waitFor(() => expect(constructoraAPI.setRate).toHaveBeenCalledWith({ buy: '62.5000', sell: '62.8500' }));
  });

  it('tasa a mano: más de 12 dígitos se rechaza con su mensaje', async () => {
    page();
    await loaded();
    const sec = region('Tasa de hoy');
    fireEvent.change(within(sec).getByLabelText('Compra'), { target: { value: '123456789.5' } });
    fireEvent.change(within(sec).getByLabelText('Venta'), { target: { value: '62' } });
    fireEvent.click(within(sec).getByRole('button', { name: 'Poner la tasa' }));
    expect(await within(sec).findByText(/hasta 8 dígitos enteros/i)).toBeTruthy();
    expect(constructoraAPI.setRate).not.toHaveBeenCalled();
  });

  it('cuentas: con `cashbox.registers` pero sin poder leerlas, no hay «Nueva cuenta»', async () => {
    vi.mocked(bankAccountsAPI.list).mockRejectedValue(bad({ detail: 'x' }, 403));
    page();
    const sec = await screen.findByRole('region', { name: 'Cuentas de banco' });
    expect(await within(sec).findByText(/Te falta el permiso «cashbox.view»/)).toBeTruthy();
    expect(within(sec).queryByRole('button', { name: 'Nueva cuenta' })).toBeNull();
  });

  it('con el recordatorio apagado, `reminder_days` ni se valida ni se manda', async () => {
    page();
    await loaded();
    const days = screen.getByLabelText('Días antes del vencimiento');
    fireEvent.click(screen.getByLabelText('Enviar recordatorio de vencimiento'));
    fireEvent.change(days, { target: { value: '99' } });
    fireEvent.click(screen.getByLabelText('Enviar recordatorio de vencimiento'));
    fireEvent.change(screen.getByLabelText('Días de bloqueo de una separación'), { target: { value: '4' } });
    save('Reglas de las ventas');
    await waitFor(() => expect(constructoraAPI.patchSettings).toHaveBeenCalledWith({ hold_days: 4 }));
  });

  it('un error por línea nombra el valor, no un número, y no interpreta HTML', async () => {
    vi.mocked(constructoraAPI.patchSettings).mockRejectedValue(bad({ allowed_origins: { 0: ['Origen inválido.'] } }));
    page();
    await loaded();
    const sec = region('Página web y API pública');
    fireEvent.change(within(sec).getByLabelText('Páginas que pueden usar la clave'), { target: { value: '<b>x</b>' } });
    save('Página web y API pública');
    expect(await within(sec).findByText('“<b>x</b>”: Origen inválido.')).toBeTruthy();
  });
});
