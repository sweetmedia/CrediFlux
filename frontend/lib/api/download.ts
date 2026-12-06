import { isAxiosError } from 'axios';
import { apiClient } from './client';

/** Mensaje `error` del cuerpo JSON de un fallo cuyo cuerpo llegó como Blob (responseType: 'blob'). */
async function detalleDeError(error: unknown): Promise<string> {
  if (!isAxiosError(error)) return '';
  const data = error.response?.data as unknown;
  try {
    const body = data instanceof Blob ? JSON.parse(await data.text()) : data;
    if (body && typeof (body as { error?: unknown }).error === 'string') return (body as { error: string }).error;
  } catch {
    /* sin cuerpo JSON */
  }
  return '';
}

/**
 * Baja un PDF del API y lo entrega como descarga (usa el nombre del Content-Disposition).
 * Pasa por `apiClient`, así que un 401 por token vencido se renueva y se reintenta solo.
 */
export async function descargarPdf(path: string, fallbackName: string, errorMsg: string): Promise<void> {
  let response;
  try {
    response = await apiClient.getResponse<Blob>(path, { responseType: 'blob' });
  } catch (error) {
    throw new Error((await detalleDeError(error)) || errorMsg);
  }

  const contentDisposition = response.headers?.['content-disposition'] as string | undefined;
  let filename = fallbackName;
  const filenameMatch = contentDisposition?.match(/filename="?([^";]+)"?/);
  if (filenameMatch?.[1]) filename = filenameMatch[1];

  const url = window.URL.createObjectURL(response.data);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
}
