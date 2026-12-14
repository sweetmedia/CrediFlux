import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/session', () => ({
  endSession: vi.fn(),
  clearStoredSession: vi.fn(),
  goToTwoFactorSetup: vi.fn(),
}));

import { apiClient } from '@/lib/api/client';
import { bankAccountsAPI } from '@/lib/api/cashbox';
import { constructoraAPI } from '@/lib/api/constructora';
import { paymentsAPI } from '@/lib/api/loans';
import { constructoraError } from '@/lib/constructora/errors';

const BASE = '/api/constructora';
const SKIP = expect.objectContaining({ skipForbiddenRedirect: true });

describe('constructoraAPI', () => {
  const get = vi.spyOn(apiClient, 'get');
  const post = vi.spyOn(apiClient, 'post');
  const patch = vi.spyOn(apiClient, 'patch');

  afterAll(() => {
    get.mockRestore();
    post.mockRestore();
    patch.mockRestore();
  });

  beforeEach(() => {
    get.mockReset().mockResolvedValue({});
    post.mockReset().mockResolvedValue({});
    patch.mockReset().mockResolvedValue({});
  });

  it('listTeam sigue `next` hasta el final y no salta a /access-denied en un 403', async () => {
    get
      .mockResolvedValueOnce({ count: 3, next: 'http://x/api/users/team/?page=2', previous: null, results: [{ id: 1 }, { id: 2 }] })
      .mockResolvedValueOnce({ count: 3, next: null, previous: null, results: [{ id: 3 }] });
    const rows = await constructoraAPI.listTeam();
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(get).toHaveBeenNthCalledWith(1, '/api/users/team/', expect.objectContaining({ params: { page: 1 }, skipForbiddenRedirect: true }));
    expect(get).toHaveBeenNthCalledWith(2, '/api/users/team/', expect.objectContaining({ params: { page: 2 }, skipForbiddenRedirect: true }));
  });

  it('las lecturas del asistente no saltan a /access-denied en un 403', async () => {
    await constructoraAPI.listSellers();
    expect(get).toHaveBeenLastCalledWith(`${BASE}/sellers/`, SKIP);
    await constructoraAPI.getLead('l1');
    expect(get).toHaveBeenLastCalledWith(`${BASE}/leads/l1/`, SKIP);
    await constructoraAPI.getUnit('u1');
    expect(get).toHaveBeenLastCalledWith(`${BASE}/units/u1/`, SKIP);
    await constructoraAPI.getProject('p1');
    expect(get).toHaveBeenLastCalledWith(`${BASE}/projects/p1/`, SKIP);
    await constructoraAPI.projectUnits('p1');
    expect(get).toHaveBeenLastCalledWith(`${BASE}/projects/p1/units/`, SKIP);
    await constructoraAPI.listBuildings({ project: 'p1' });
    expect(get).toHaveBeenLastCalledWith(`${BASE}/buildings/`, expect.objectContaining({ skipForbiddenRedirect: true, params: { project: 'p1' } }));
  });

  it('holdImpact pregunta por `days` sin saltar a /access-denied', async () => {
    await constructoraAPI.holdImpact(15);
    expect(get).toHaveBeenLastCalledWith(`${BASE}/settings/hold-impact/`, { params: { days: 15 }, skipForbiddenRedirect: true });
  });

  it('getSale no salta a /access-denied en un 403: cada página lo explica', async () => {
    await constructoraAPI.getSale('s1');
    expect(get).toHaveBeenLastCalledWith(`${BASE}/sales/s1/`, SKIP);
  });

  it('la lista de autorizadores no salta a /access-denied en un 403: el diálogo muestra el error', async () => {
    await paymentsAPI.getReverseAuthorizers();
    expect(get).toHaveBeenLastCalledWith('/api/users/authorizers/', SKIP);
  });

  it('registerPayment hace POST a payments/ y no salta a /access-denied en un 403', async () => {
    const body = { amount: '100.00', currency: 'DOP', method: 'cash', destination: 'caja' } as const;
    await constructoraAPI.registerPayment('s1', body);
    expect(post).toHaveBeenCalledWith(`${BASE}/sales/s1/payments/`, body, SKIP);
  });

  it('registerPayment con comprobante va en multipart con los campos como texto y item_ids repetido', async () => {
    const pdf = new File(['%PDF'], 'voucher.pdf', { type: 'application/pdf' });
    await constructoraAPI.registerPayment('s1', {
      amount: '32169.14', currency: 'DOP', rate: '62.8500', method: 'transfer', destination: 'banco',
      bank_account: 'acc-1', reference: 'TRF 1', item_ids: ['i-2', 'i-1'],
    }, pdf);
    const [url, form, config] = post.mock.calls.at(-1) as unknown as [string, FormData, { headers: Record<string, string>; skipForbiddenRedirect: boolean }];
    expect(url).toBe(`${BASE}/sales/s1/payments/`);
    expect(form).toBeInstanceOf(FormData);
    expect(Object.fromEntries([...form.entries()].filter(([k]) => k !== 'item_ids' && k !== 'voucher'))).toEqual({
      amount: '32169.14', currency: 'DOP', rate: '62.8500', method: 'transfer', destination: 'banco', bank_account: 'acc-1', reference: 'TRF 1',
    });
    expect(form.getAll('item_ids')).toEqual(['i-2', 'i-1']);
    expect(form.get('voucher')).toBe(pdf);
    expect(config).toMatchObject({ skipForbiddenRedirect: true, headers: { 'Content-Type': 'multipart/form-data' } });
  });

  it('el comprobante de un pago existente: POST multipart con el campo `voucher` y DELETE', async () => {
    const png = new File(['x'], 'v.png', { type: 'image/png' });
    await constructoraAPI.setVoucher('p1', png);
    const [url, form, config] = post.mock.calls.at(-1) as unknown as [string, FormData, object];
    expect(url).toBe(`${BASE}/payments/p1/voucher/`);
    expect(form.get('voucher')).toBe(png);
    expect(config).toMatchObject({ skipForbiddenRedirect: true });
    const del = vi.spyOn(apiClient, 'delete').mockResolvedValue({});
    await constructoraAPI.clearVoucher('p1');
    expect(del).toHaveBeenCalledWith(`${BASE}/payments/p1/voucher/`, SKIP);
    del.mockRestore();
  });

  it('voidPayment manda {reason, authorizer_id, code} a payments/{id}/void/', async () => {
    await constructoraAPI.voidPayment('p1', { reason: 'duplicado', authorizer_id: 7, code: '123456' });
    expect(post).toHaveBeenCalledWith(
      `${BASE}/payments/p1/void/`,
      { reason: 'duplicado', authorizer_id: 7, code: '123456' },
      SKIP,
    );
  });

  it('una función por ruta: resumen, unidades en bloque, plan, avisos y comisiones', async () => {
    await constructoraAPI.projectsSummary();
    expect(get).toHaveBeenLastCalledWith(`${BASE}/projects/summary/`);
    await constructoraAPI.bulkUnits('b1', { positions: [{ suffix: '01', unit_type: 't1' }], floors: [1, 2] });
    expect(post).toHaveBeenLastCalledWith(
      `${BASE}/buildings/b1/units/bulk/`,
      { positions: [{ suffix: '01', unit_type: 't1' }], floors: [1, 2] },
      SKIP,
    );
    await constructoraAPI.replanPreview('s1', { tramos: [{ count: 3 }] });
    expect(post).toHaveBeenLastCalledWith(`${BASE}/sales/s1/plan/preview/`, { tramos: [{ count: 3 }] }, SKIP);
    await constructoraAPI.replan('s1', { tramos: [{ count: 3 }], reason: 'x', confirm_warnings: true });
    expect(post).toHaveBeenLastCalledWith(
      `${BASE}/sales/s1/plan/`,
      { tramos: [{ count: 3 }], reason: 'x', confirm_warnings: true },
      SKIP,
    );
    await constructoraAPI.cancelSale('s1', 'Se desistió');
    expect(post).toHaveBeenLastCalledWith(`${BASE}/sales/s1/cancel/`, { reason: 'Se desistió' }, SKIP);
    await constructoraAPI.cancelSale('s1', 'Desistió', { authorizer_id: 7, code: '123456' });
    expect(post).toHaveBeenLastCalledWith(
      `${BASE}/sales/s1/cancel/`, { reason: 'Desistió', authorizer_id: 7, code: '123456' }, SKIP,
    );
    await constructoraAPI.setCoBuyer('s1', 'c2');
    expect(patch).toHaveBeenLastCalledWith(`${BASE}/sales/s1/co-buyer/`, { co_buyer: 'c2' }, SKIP);
    await constructoraAPI.setCoBuyer('s1', null);
    expect(patch).toHaveBeenLastCalledWith(`${BASE}/sales/s1/co-buyer/`, { co_buyer: null }, SKIP);
    await constructoraAPI.setPromiseSigned('s1', '2025-09-30');
    expect(post).toHaveBeenLastCalledWith(`${BASE}/sales/s1/promise-signed/`, { date: '2025-09-30' }, SKIP);
    await constructoraAPI.getRules();
    expect(get).toHaveBeenLastCalledWith(`${BASE}/settings/rules/`, SKIP);
    expect(constructoraAPI.voucherUrl('p1')).toBe(`${BASE}/payments/p1/voucher/`);
    await constructoraAPI.deliverSale('s1');
    expect(post).toHaveBeenLastCalledWith(`${BASE}/sales/s1/deliver/`, {}, SKIP);
    await constructoraAPI.sendBalance('s1', ['email']);
    expect(post).toHaveBeenLastCalledWith(`${BASE}/sales/s1/send-balance/`, { channels: ['email'] }, SKIP);
    await constructoraAPI.setNotifyBuyer('s1', false);
    expect(post).toHaveBeenLastCalledWith(`${BASE}/sales/s1/notify-buyer/`, { enabled: false }, SKIP);
    await constructoraAPI.confirmDeposit('p1');
    expect(post).toHaveBeenLastCalledWith(`${BASE}/payments/p1/confirm-deposit/`, {}, SKIP);
    await constructoraAPI.setCommissionAmount('c1', { amount: '10.00', reason: 'ajuste' });
    expect(patch).toHaveBeenLastCalledWith(`${BASE}/commissions/c1/`, { amount: '10.00', reason: 'ajuste' }, SKIP);
    await constructoraAPI.earnCommission('c1');
    expect(post).toHaveBeenLastCalledWith(`${BASE}/commissions/c1/earn/`, {}, SKIP);
    await constructoraAPI.cancelCommission('c1', 'error');
    expect(post).toHaveBeenLastCalledWith(`${BASE}/commissions/c1/cancel/`, { reason: 'error' }, SKIP);
    await constructoraAPI.payCommissionsBatch({ ids: ['c1', 'c2'], destination: 'banco', bank_account: 'a1', date: '2026-04-10', authorizer_id: 3, code: '123456' });
    expect(post).toHaveBeenLastCalledWith(
      `${BASE}/commissions/pay-batch/`,
      { ids: ['c1', 'c2'], destination: 'banco', bank_account: 'a1', date: '2026-04-10', authorizer_id: 3, code: '123456' },
      SKIP,
    );
    expect(constructoraAPI.commissionsExportUrl()).toBe(`${BASE}/commissions/export/`);
  });

  it('las lecturas con filtros mandan los parámetros', async () => {
    await constructoraAPI.listSales({ status: 'activa', page_size: 500 });
    expect(get).toHaveBeenLastCalledWith(`${BASE}/sales/`, { params: { status: 'activa', page_size: 500 } });
    await constructoraAPI.todayRate();
    expect(get).toHaveBeenLastCalledWith(`${BASE}/exchange-rates/today/`);
    await constructoraAPI.todayRate('2026-04-08');
    expect(get).toHaveBeenLastCalledWith(`${BASE}/exchange-rates/today/`, { params: { date: '2026-04-08' } });
    await constructoraAPI.commissionsSummary({ from: '2026-01-01' });
    expect(get).toHaveBeenLastCalledWith(`${BASE}/commissions/summary/`, { params: { from: '2026-01-01' } });
  });

  it('las rutas de PDF son relativas al API para abrirlas con el JWT', () => {
    expect(constructoraAPI.balancePdfUrl('s1')).toBe(`${BASE}/sales/s1/balance.pdf`);
    expect(constructoraAPI.statementPdfUrl('s1')).toBe(`${BASE}/sales/s1/statement.pdf`);
    expect(constructoraAPI.receiptPdfUrl('p1')).toBe(`${BASE}/payments/p1/receipt.pdf`);
  });

  it('las cuentas de banco piden sólo las activas con ?active=1', async () => {
    await bankAccountsAPI.list({ active: true });
    expect(get).toHaveBeenLastCalledWith('/api/cashbox/bank-accounts/', {
      params: { active: 1, page_size: 500 },
      skipForbiddenRedirect: true,
    });
  });

  it('configuración: PATCH de settings, PUT del vendedor y PATCH JSON del proyecto no saltan a /access-denied', async () => {
    const put = vi.spyOn(apiClient, 'put').mockResolvedValue({});
    await constructoraAPI.patchSettings({ hold_days: 5 });
    expect(patch).toHaveBeenLastCalledWith(`${BASE}/settings/`, { hold_days: 5 }, SKIP);
    const ficha = { kind: 'externo', notes: 'Corredor', name: '', is_active: true, email: '', id_type: '', id_number: '', phone: '', address: '', bank_name: '', bank_account_type: '', bank_account_number: '' } as const;
    await constructoraAPI.putSeller('s7', ficha);
    expect(put).toHaveBeenLastCalledWith(`${BASE}/sellers/s7/`, ficha, SKIP);
    await constructoraAPI.createSeller({ ...ficha, name: 'Corredora Luna' });
    expect(post).toHaveBeenLastCalledWith(`${BASE}/sellers/`, { ...ficha, name: 'Corredora Luna' }, SKIP);
    await constructoraAPI.sellerCandidates();
    expect(get).toHaveBeenLastCalledWith(`${BASE}/sellers/candidates/`, SKIP);
    const foto = new File(['x'], 'foto.png', { type: 'image/png' });
    await constructoraAPI.uploadSellerPhoto('s7', foto);
    const [url, form, config] = post.mock.calls.at(-1)!;
    expect(url).toBe(`${BASE}/sellers/s7/photo/`);
    expect((form as FormData).get('image')).toBe(foto);
    expect(config).toEqual({ skipForbiddenRedirect: true, headers: { 'Content-Type': 'multipart/form-data' } });
    const del = vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined as never);
    await constructoraAPI.deleteSellerPhoto('s7');
    expect(del).toHaveBeenLastCalledWith(`${BASE}/sellers/s7/photo/`, SKIP);
    del.mockRestore();
    await constructoraAPI.patchProject('p1', { commission_enabled: true });
    expect(patch).toHaveBeenLastCalledWith(`${BASE}/projects/p1/`, { commission_enabled: true }, SKIP);
    await constructoraAPI.rotateKey();
    expect(post).toHaveBeenLastCalledWith(`${BASE}/settings/rotate-key/`, {}, SKIP);
    put.mockRestore();
  });
});

describe('apiClient: skipForbiddenRedirect', () => {
  const forbidden: AxiosAdapter = (config: InternalAxiosRequestConfig) =>
    Promise.reject(
      new AxiosError('Request failed with status code 403', '403', config, null, {
        status: 403,
        statusText: '',
        data: { detail: 'No tiene permiso para cambiar la tasa del pago.', code: 'tasa_sin_permiso' },
        headers: {},
        config,
      }),
    );
  const hrefs: string[] = [];

  beforeEach(() => {
    hrefs.length = 0;
    vi.stubGlobal('location', {
      hostname: 'localhost',
      protocol: 'http:',
      pathname: '/constructora/sales/s1/payment',
      get href() {
        return 'http://localhost/constructora/sales/s1/payment';
      },
      set href(value: string) {
        hrefs.push(value);
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('con la opción, el 403 rechaza sin cambiar de página', async () => {
    await expect(
      apiClient.post('/x/', {}, { adapter: forbidden, skipForbiddenRedirect: true }),
    ).rejects.toMatchObject({ response: { status: 403 } });
    expect(hrefs).toEqual([]);
  });

  it('sin la opción, el 403 sigue yendo a /access-denied', async () => {
    await expect(apiClient.post('/x/', {}, { adapter: forbidden })).rejects.toBeTruthy();
    expect(hrefs).toHaveLength(1);
    expect(hrefs[0]).toMatch(/^\/access-denied\?/);
  });
});

describe('constructoraError', () => {
  const axiosErr = (data: unknown, status = 400) =>
    new AxiosError('x', String(status), undefined, null, {
      status,
      statusText: '',
      data,
      headers: {},
      config: { headers: {} } as InternalAxiosRequestConfig,
    });

  it('manda `code` sobre `detail`', () => {
    const msg = constructoraError(axiosErr({ detail: 'texto del servidor', code: 'sin_tasa' }));
    expect(msg).not.toBe('texto del servidor');
    expect(msg).toMatch(/tasa/i);
  });

  it('cubre todos los códigos de la tabla con texto propio', () => {
    for (const code of [
      'efectivo_moneda', 'sin_tasa', 'tasa_sin_permiso', 'sin_turno', 'ya_anulado',
      'venta_entregada', 'venta_cerrada', 'muy_pronto', 'separacion_pendiente', 'sin_motivo',
      'zelle_destino', 'comprobante_invalido', 'moneda_no_aceptada', 'elige_cuotas', 'excede', 'cuenta_invalida',
      'items_invalidos', 'tasa_invalida', 'monto_invalido', 'fecha_invalida', 'moneda_invalida', 'metodo_invalido',
      'destino_invalido', 'pago_anulado', 'no_es_deposito', 'ya_confirmado', 'sin_comprobante',
    ]) {
      const msg = constructoraError(axiosErr({ detail: 'zzz', code }));
      expect(msg, code).not.toBe('zzz');
      expect(msg.length, code).toBeGreaterThan(10);
    }
  });

  it('sin código usa `detail`; un código desconocido también', () => {
    expect(constructoraError(axiosErr({ detail: 'La unidad ya tiene una venta vigente.' }))).toBe(
      'La unidad ya tiene una venta vigente.',
    );
    expect(constructoraError(axiosErr({ detail: 'Algo pasó', code: 'otro_codigo' }))).toBe('Algo pasó');
  });

  it('un `code` de lista (TOTP: «Quedan N intentos») se muestra tal cual', () => {
    expect(constructoraError(axiosErr({ code: ['Código incorrecto. Quedan 2 intentos.'] }))).toBe(
      'Código incorrecto. Quedan 2 intentos.',
    );
  });

  it('cae al mensaje genérico del cliente o al fallback', () => {
    expect(constructoraError(axiosErr({}, 500))).toMatch(/servidor/i);
    expect(constructoraError(new Error('Failed to fetch'), 'No se pudo guardar')).toBe('No se pudo guardar');
    expect(constructoraError(new Error('El PDF no está disponible'))).toBe('El PDF no está disponible');
  });
});
