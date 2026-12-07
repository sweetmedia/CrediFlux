import type { AxiosResponse } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiClient } from '@/lib/api/client';
import { downloadFile, downloadPdf, openFile, openPdf } from '@/lib/api/download';

const PATH = '/api/constructora/sales/s1/balance.pdf';

function respuesta(body: BlobPart, type: string, headers: Record<string, string> = {}) {
  return {
    status: 200,
    data: new Blob([body], { type }),
    headers: { 'content-type': type, ...headers },
  } as unknown as AxiosResponse<Blob>;
}

describe('descarga de PDF con el JWT', () => {
  const getResponse = vi.spyOn(apiClient, 'getResponse');
  const postResponse = vi.spyOn(apiClient, 'postResponse');
  const createObjectURL = vi.fn(() => 'blob:pdf-1');
  const revokeObjectURL = vi.fn();
  let ventana: { location: { href: string }; close: ReturnType<typeof vi.fn> };
  const open = vi.fn();

  beforeEach(() => {
    getResponse.mockReset();
    postResponse.mockReset();
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    ventana = { location: { href: '' }, close: vi.fn() };
    open.mockReset().mockReturnValue(ventana);
    vi.stubGlobal('open', open);
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  });
  afterEach(() => vi.unstubAllGlobals());

  it('pide el PDF como blob, sin saltar a /access-denied, y lo abre en la pestaña', async () => {
    getResponse.mockResolvedValue(respuesta('%PDF-1.4', 'application/pdf'));
    await openPdf(PATH);
    expect(getResponse).toHaveBeenCalledWith(
      PATH,
      expect.objectContaining({ responseType: 'blob', skipForbiddenRedirect: true }),
    );
    expect(ventana.location.href).toBe('blob:pdf-1');
    expect(ventana.close).not.toHaveBeenCalled();
  });

  it('una respuesta JSON de error rechaza con el detail y cierra la pestaña', async () => {
    getResponse.mockResolvedValue(
      respuesta(JSON.stringify({ detail: 'No tiene permiso para ver esta venta.' }), 'application/json'),
    );
    await expect(openPdf(PATH)).rejects.toThrow('No tiene permiso para ver esta venta.');
    expect(ventana.close).toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('un error HTTP con cuerpo blob JSON también rechaza con el detail', async () => {
    getResponse.mockRejectedValue(
      Object.assign(new Error('Request failed with status code 404'), {
        isAxiosError: true,
        response: {
          status: 404,
          data: new Blob([JSON.stringify({ detail: 'No encontrado.' })], { type: 'application/json' }),
        },
      }),
    );
    await expect(openPdf(PATH)).rejects.toThrow('No encontrado.');
  });

  it('un cuerpo que no es JSON ni PDF da un mensaje en español', async () => {
    getResponse.mockResolvedValue(respuesta('<html>', 'text/html'));
    await expect(openPdf(PATH)).rejects.toThrow(/PDF/);
  });

  it('con cuerpo, pide el PDF por POST con la misma comprobación de tipo', async () => {
    postResponse.mockResolvedValue(respuesta('%PDF-1.4', 'application/pdf'));
    await openPdf('/api/x/preview/', { promise_clauses: 'PRIMERA' });
    expect(postResponse).toHaveBeenCalledWith(
      '/api/x/preview/', { promise_clauses: 'PRIMERA' },
      expect.objectContaining({ responseType: 'blob', skipForbiddenRedirect: true }),
    );
    expect(getResponse).not.toHaveBeenCalled();
    expect(ventana.location.href).toBe('blob:pdf-1');
    postResponse.mockResolvedValue(respuesta('<html>', 'text/html'));
    await expect(openPdf('/api/x/preview/', {})).rejects.toThrow(/PDF/);
    expect(ventana.close).toHaveBeenCalled();
  });

  it('si el navegador bloquea la pestaña, lo dice', async () => {
    open.mockReturnValue(null);
    getResponse.mockResolvedValue(respuesta('%PDF', 'application/pdf'));
    await expect(openPdf(PATH)).rejects.toThrow(/ventanas emergentes/i);
  });

  it('downloadPdf usa el nombre de Content-Disposition y, si falta, el de respaldo', async () => {
    const clicks: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(this.download);
    });
    getResponse.mockResolvedValueOnce(
      respuesta('%PDF', 'application/pdf', { 'content-disposition': 'attachment; filename="balance-VT-2025-0042.pdf"' }),
    );
    await downloadPdf(PATH, 'respaldo.pdf');
    getResponse.mockResolvedValueOnce(respuesta('%PDF', 'application/pdf'));
    await downloadPdf(PATH, 'respaldo.pdf');
    expect(clicks).toEqual(['balance-VT-2025-0042.pdf', 'respaldo.pdf']);
    click.mockRestore();
  });

  it('downloadPdf con un error JSON rechaza con el detail', async () => {
    getResponse.mockResolvedValue(respuesta(JSON.stringify({ detail: 'Sin permiso.' }), 'application/json'));
    await expect(downloadPdf(PATH, 'x.pdf')).rejects.toThrow('Sin permiso.');
  });

  it('downloadFile pide el archivo con los params y el JWT, y usa el nombre del servidor', async () => {
    const clicks: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(this.download);
    });
    getResponse.mockResolvedValue(respuesta('a,b', 'text/csv', { 'content-disposition': 'attachment; filename="ventas-2026-04-10.csv"' }));
    await downloadFile('/api/constructora/sales/export/', { status: 'activa' }, 'ventas.csv');
    expect(getResponse).toHaveBeenCalledWith(
      '/api/constructora/sales/export/',
      expect.objectContaining({ params: { status: 'activa' }, responseType: 'blob', skipForbiddenRedirect: true }),
    );
    expect(clicks).toEqual(['ventas-2026-04-10.csv']);
    click.mockRestore();
  });

  it('downloadFile con un 400 (demasiadas_filas) rechaza con el detail', async () => {
    getResponse.mockRejectedValue(
      Object.assign(new Error('Request failed with status code 400'), {
        isAxiosError: true,
        response: {
          status: 400,
          data: new Blob([JSON.stringify({ detail: 'Hay más de 5,000 filas: filtra para exportar.', code: 'demasiadas_filas' })], { type: 'application/json' }),
        },
      }),
    );
    await expect(downloadFile('/api/constructora/sales/export/', {}, 'ventas.csv')).rejects.toThrow('Hay más de 5,000 filas: filtra para exportar.');
  });

  it('openFile abre en la pestaña cualquier tipo de archivo (el comprobante puede ser una imagen)', async () => {
    getResponse.mockResolvedValue(respuesta('PNG', 'image/png'));
    await openFile('/api/constructora/payments/p1/voucher/');
    expect(getResponse).toHaveBeenCalledWith(
      '/api/constructora/payments/p1/voucher/',
      expect.objectContaining({ responseType: 'blob', skipForbiddenRedirect: true }),
    );
    expect(ventana.location.href).toBe('blob:pdf-1');
  });

  it.each(['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/html; charset=utf-8'])(
    'openFile no abre un %s (correría en el origen de la app) y cierra la pestaña',
    async (tipo) => {
      getResponse.mockResolvedValue(respuesta('<script>alert(1)</script>', tipo));
      await expect(openFile('/api/constructora/payments/p1/voucher/')).rejects.toThrow('No se pudo abrir el archivo.');
      expect(createObjectURL).not.toHaveBeenCalled();
      expect(ventana.close).toHaveBeenCalled();
    },
  );

  it('openFile reenvuelve el blob con el tipo validado', async () => {
    getResponse.mockResolvedValue(respuesta('%PDF', 'application/pdf; charset=binary'));
    await openFile('/api/constructora/payments/p1/voucher/');
    const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
    expect(blob.type).toBe('application/pdf');
  });

  it('openFile con un error JSON rechaza con el detail y cierra la pestaña', async () => {
    getResponse.mockResolvedValue(respuesta(JSON.stringify({ detail: 'El pago no tiene comprobante.' }), 'application/json'));
    await expect(openFile('/api/constructora/payments/p1/voucher/')).rejects.toThrow('El pago no tiene comprobante.');
    expect(ventana.close).toHaveBeenCalled();
  });
});
