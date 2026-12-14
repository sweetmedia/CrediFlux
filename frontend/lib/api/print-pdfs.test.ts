import { beforeEach, describe, expect, it, vi } from 'vitest';

const getResponse = vi.fn();

vi.mock('./client', () => ({
  apiClient: { getResponse: (...args: unknown[]) => getResponse(...args) },
  getApiUrl: () => 'http://api.test',
}));

import { collectionsAPI, loansAPI, paymentsAPI } from './loans';
import { cashboxAPI } from './cashbox';

beforeEach(() => {
  getResponse.mockReset().mockResolvedValue({
    headers: { 'content-disposition': 'attachment; filename="x.pdf"' },
    data: new Blob(['%PDF'], { type: 'application/pdf' }),
  });
  window.URL.createObjectURL = vi.fn(() => 'blob:x');
  window.URL.revokeObjectURL = vi.fn();
  HTMLAnchorElement.prototype.click = vi.fn();
});

// La descarga pasa por apiClient (con su refresh del 401): la ruta relativa es lo que se pide.
const urlLlamada = () => `http://api.test${getResponse.mock.calls.at(-1)?.[0] as string}`;

describe('descargas de impresos: URL que se llama', () => {
  it('recibo: sin formato no manda parámetro; con formato lo manda', async () => {
    await paymentsAPI.downloadReceipt('p-1');
    expect(urlLlamada()).toBe('http://api.test/api/loans/payments/p-1/receipt-pdf/');
    await paymentsAPI.downloadReceipt('p-1', 'ticket');
    expect(urlLlamada()).toBe('http://api.test/api/loans/payments/p-1/receipt-pdf/?formato=ticket');
    await paymentsAPI.downloadReceipt('p-1', 'carta');
    expect(urlLlamada()).toBe('http://api.test/api/loans/payments/p-1/receipt-pdf/?formato=carta');
  });

  it('balance de cuotas: carta por defecto o ticket', async () => {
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

  it('amortización, desembolso y compromiso de pago también llevan el tamaño elegido', async () => {
    await loansAPI.downloadAmortization('l-1', 'ticket');
    expect(urlLlamada()).toBe('http://api.test/api/loans/l-1/amortization-pdf/?formato=ticket');
    await loansAPI.downloadDisbursementTicket('l-1', 'carta');
    expect(urlLlamada()).toBe('http://api.test/api/loans/l-1/disbursement-ticket/?formato=carta');
    await collectionsAPI.downloadPromiseTicket('c-1', 'carta');
    expect(urlLlamada()).toBe('http://api.test/api/loans/collection-contacts/c-1/promise-ticket/?formato=carta');
  });

  it('cierre de caja: carta por defecto o ticket', async () => {
    await cashboxAPI.downloadClosePdf('s-1');
    expect(urlLlamada()).toBe('http://api.test/api/cashbox/sessions/s-1/close-pdf/?formato=carta');
    await cashboxAPI.downloadClosePdf('s-1', 'ticket');
    expect(urlLlamada()).toBe('http://api.test/api/cashbox/sessions/s-1/close-pdf/?formato=ticket');
  });

  it('un 400 del backend sube su mensaje', async () => {
    const cuerpo = new Blob([JSON.stringify({ error: 'La caja sigue abierta' })], { type: 'application/json' });
    getResponse.mockRejectedValue(Object.assign(new Error('400'), { isAxiosError: true, response: { status: 400, data: cuerpo } }));
    await expect(cashboxAPI.downloadClosePdf('s-1')).rejects.toThrow('La caja sigue abierta');
  });

  it('pide el PDF como blob por apiClient y usa el nombre de Content-Disposition', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
    let nombre = '';
    click.mockImplementation(function (this: HTMLAnchorElement) {
      nombre = this.download;
    });
    await loansAPI.downloadAmortization('l-1');
    expect(getResponse).toHaveBeenCalledWith('/api/loans/l-1/amortization-pdf/', { responseType: 'blob' });
    expect(nombre).toBe('x.pdf');
  });

  it('un fallo sin cuerpo JSON usa el mensaje por defecto', async () => {
    getResponse.mockRejectedValue(new Error('network'));
    await expect(loansAPI.downloadAmortization('l-1')).rejects.toThrow('Error al descargar la tabla de amortización');
  });
});
