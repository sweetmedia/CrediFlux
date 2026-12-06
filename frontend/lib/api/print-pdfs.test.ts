import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./client', () => ({
  apiClient: {},
  getApiUrl: () => 'http://api.test',
}));

import { collectionsAPI, loansAPI, paymentsAPI } from './loans';
import { cashboxAPI } from './cashbox';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({
    ok: true,
    headers: new Headers({ 'Content-Disposition': 'attachment; filename="x.pdf"' }),
    blob: async () => new Blob(['%PDF'], { type: 'application/pdf' }),
  });
  vi.stubGlobal('fetch', fetchMock);
  window.URL.createObjectURL = vi.fn(() => 'blob:x');
  window.URL.revokeObjectURL = vi.fn();
  HTMLAnchorElement.prototype.click = vi.fn();
  localStorage.setItem('access_token', 't');
});

const urlLlamada = () => fetchMock.mock.calls.at(-1)?.[0] as string;

describe('descargas de impresos: URL que se llama', () => {
  it('recibo: sin formato no manda parámetro; con formato lo manda', async () => {
    await paymentsAPI.downloadReceipt('p-1');
    expect(urlLlamada()).toBe('http://api.test/api/loans/payments/p-1/receipt-pdf/');
    await paymentsAPI.downloadReceipt('p-1', 'ticket');
    expect(urlLlamada()).toBe('http://api.test/api/loans/payments/p-1/receipt-pdf/?formato=ticket');
    await paymentsAPI.downloadReceipt('p-1', 'media-carta');
    expect(urlLlamada()).toBe('http://api.test/api/loans/payments/p-1/receipt-pdf/?formato=media-carta');
  });

  it('estado de cuenta (balance): carta por defecto o ticket', async () => {
    await loansAPI.downloadBalanceReport('l-1');
    expect(urlLlamada()).toBe('http://api.test/api/loans/l-1/balance_report/');
    await loansAPI.downloadBalanceReport('l-1', 'ticket');
    expect(urlLlamada()).toBe('http://api.test/api/loans/l-1/balance_report/?formato=ticket');
  });

  it('tabla de amortización', async () => {
    await loansAPI.downloadAmortization('l-1');
    expect(urlLlamada()).toBe('http://api.test/api/loans/l-1/amortization-pdf/');
  });

  it('intimación de pago', async () => {
    await loansAPI.downloadIntimacion('l-1');
    expect(urlLlamada()).toBe('http://api.test/api/loans/l-1/intimacion-pdf/');
  });

  it('comprobante de desembolso', async () => {
    await loansAPI.downloadDisbursementTicket('l-1');
    expect(urlLlamada()).toBe('http://api.test/api/loans/l-1/disbursement-ticket/');
  });

  it('compromiso de pago', async () => {
    await collectionsAPI.downloadPromiseTicket('c-9');
    expect(urlLlamada()).toBe('http://api.test/api/loans/collection-contacts/c-9/promise-ticket/');
  });

  it('cierre de caja: carta por defecto o ticket', async () => {
    await cashboxAPI.downloadClosePdf('s-1');
    expect(urlLlamada()).toBe('http://api.test/api/cashbox/sessions/s-1/close-pdf/?formato=carta');
    await cashboxAPI.downloadClosePdf('s-1', 'ticket');
    expect(urlLlamada()).toBe('http://api.test/api/cashbox/sessions/s-1/close-pdf/?formato=ticket');
  });

  it('un 400 del backend sube su mensaje', async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: 'La caja sigue abierta' }) });
    await expect(cashboxAPI.downloadClosePdf('s-1')).rejects.toThrow('La caja sigue abierta');
  });
});
