/**
 * PDFs del backend, que piden el JWT: no se pueden abrir con un enlace directo. Se bajan como
 * blob con `apiClient` y se abren en otra pestaña o se descargan. Un error llega como JSON
 * (`{detail}`): se convierte en `Error(detail)` para mostrarlo en un aviso.
 */
import { isAxiosError } from 'axios';
import { apiClient } from './client';

const GENERIC = 'No se pudo obtener el PDF. Intenta de nuevo.';

function readBlob(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

/** `detail` de un cuerpo de error en un blob (o en un objeto ya leído); null si no hay. */
async function detailOf(data: unknown): Promise<string | null> {
  try {
    const parsed = data instanceof Blob ? JSON.parse(await readBlob(data)) : data;
    const detail = (parsed as { detail?: unknown } | null)?.detail;
    return typeof detail === 'string' && detail ? detail : null;
  } catch {
    return null;
  }
}

function header(headers: unknown, name: string): string {
  const h = headers as { get?: (n: string) => unknown; [k: string]: unknown } | undefined;
  const value = (typeof h?.get === 'function' ? h.get(name) : undefined) ?? h?.[name];
  return typeof value === 'string' ? value : '';
}

/** Baja el PDF; rechaza con `Error(detail)` si la respuesta no es un PDF. */
async function fetchPdf(path: string, body?: unknown): Promise<{ blob: Blob; filename: string | null }> {
  let response;
  try {
    const config = { responseType: 'blob', skipForbiddenRedirect: true, headers: { Accept: 'application/pdf' } } as const;
    response = body === undefined
      ? await apiClient.getResponse<Blob>(path, config)
      : await apiClient.postResponse<Blob>(path, body, config);
  } catch (err) {
    const detail = await detailOf((err as { response?: { data?: unknown } })?.response?.data);
    if (detail) throw new Error(detail);
    throw err;
  }
  const blob = response.data;
  const type = header(response.headers, 'content-type') || blob.type;
  if (!type.toLowerCase().startsWith('application/pdf')) {
    throw new Error((await detailOf(blob)) ?? GENERIC);
  }
  const name = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header(response.headers, 'content-disposition'))?.[1];
  return { blob, filename: name ? decodeURIComponent(name) : null };
}

/**
 * Abre el PDF en una pestaña nueva (se abre antes de pedirlo para que el navegador no la bloquee).
 * Con `body` lo pide por POST (el ejemplo de la promesa se arma con lo que se está editando).
 */
export async function openPdf(path: string, body?: unknown): Promise<void> {
  const tab = window.open('', '_blank');
  if (!tab) throw new Error('El navegador bloqueó la ventana del PDF. Permite las ventanas emergentes e intenta de nuevo.');
  try {
    const { blob } = await fetchPdf(path, body);
    const url = URL.createObjectURL(blob);
    tab.location.href = url;
    // La pestaña ya cargó el blob para entonces; se libera la memoria.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    tab.close();
    throw err;
  }
}

const OPENABLE_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];

/**
 * Abre en una pestaña nueva un archivo que pide el JWT y que no tiene por qué ser PDF (el comprobante
 * de un pago es PDF o imagen). Una respuesta JSON es un error: rechaza con su `detail`.
 */
export async function openFile(path: string): Promise<void> {
  const tab = window.open('', '_blank');
  if (!tab) throw new Error('El navegador bloqueó la ventana del archivo. Permite las ventanas emergentes e intenta de nuevo.');
  try {
    let response;
    try {
      response = await apiClient.getResponse<Blob>(path, { responseType: 'blob', skipForbiddenRedirect: true });
    } catch (err) {
      const detail = await detailOf((err as { response?: { data?: unknown } })?.response?.data);
      if (detail) throw new Error(detail);
      throw err;
    }
    const type = (header(response.headers, 'content-type') || response.data.type).toLowerCase();
    if (type.startsWith('application/json')) throw new Error((await detailOf(response.data)) ?? 'No se pudo abrir el archivo.');
    // Sólo tipos que el navegador muestra sin ejecutar nada: un HTML o SVG abierto como blob correría
    // en el origen de la app. El blob se reenvuelve con el tipo ya validado.
    const allowed = OPENABLE_TYPES.find((item) => type === item || type.startsWith(`${item};`));
    if (!allowed) throw new Error('No se pudo abrir el archivo.');
    const url = URL.createObjectURL(new Blob([response.data], { type: allowed }));
    tab.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    tab.close();
    throw err;
  }
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Descarga el PDF; el nombre sale de `Content-Disposition` y, si falta, es `fallbackName`. */
export async function downloadPdf(path: string, fallbackName: string): Promise<void> {
  const { blob, filename } = await fetchPdf(path);
  saveBlob(blob, filename ?? fallbackName);
}

/**
 * Descarga un archivo (p. ej. el CSV de «Exportar») con el JWT y los `params` de la lista. Un error
 * llega como JSON (`{detail}`, p. ej. `demasiadas_filas`): rechaza con `Error(detail)` para un aviso.
 */
export async function downloadFile(
  path: string,
  params: Record<string, string | number | boolean | undefined>,
  fallbackName: string,
): Promise<void> {
  let response;
  try {
    response = await apiClient.getResponse<Blob>(path, { params, responseType: 'blob', skipForbiddenRedirect: true });
  } catch (err) {
    const detail = await detailOf((err as { response?: { data?: unknown } })?.response?.data);
    if (detail) throw new Error(detail);
    throw err;
  }
  const name = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header(response.headers, 'content-disposition'))?.[1];
  saveBlob(response.data, name ? decodeURIComponent(name) : fallbackName);
}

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
 * La usan los impresos de préstamos y caja; los de la constructora usan `downloadPdf`.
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
