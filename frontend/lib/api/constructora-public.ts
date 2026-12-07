/**
 * Cliente de la API pública de Constructora (`/api/public/v1/`), la que usa la web de la
 * constructora y la página `/disponibilidad`.
 *
 * Es `fetch` a propósito: nada de `apiClient`, sus interceptores ni el JWT. Una persona con sesión
 * abierta ve exactamente lo que ve el público. No manda cookies (`credentials: 'omit'`) ni
 * `Authorization`; la única credencial es la clave pública en `X-CrediFlux-Key`. La clave no se
 * escribe en ningún log.
 */
import { getApiUrl } from '@/lib/api/client';

export const PUBLIC_KEY_HEADER = 'X-CrediFlux-Key';

export type PublicUnitStatus = 'disponible' | 'no_disponible';

export interface PublicProject {
  code: string;
  name: string;
  location: string;
  currency: 'USD' | 'DOP';
  delivery_date: string;
  photo_url: string | null;
  /** Enlaces firmados; se descartan los vacíos al mostrarlos. */
  photos: (string | null)[];
  units_total: number;
  units_available: number;
}

export interface PublicUnit {
  id: string;
  building: string;
  floor: number;
  number: string;
  type: string;
  area_m2: string;
  bedrooms: number;
  bathrooms: string;
  status: PublicUnitStatus;
  /** `null` si el proyecto no publica precios. */
  price: string | null;
  currency: 'USD' | 'DOP';
  thumbnail_url: string | null;
  floor_plan_url: string | null;
}

export interface PublicInquiryBody {
  name: string;
  phone: string;
  email: string;
  message: string;
  /** Campo trampa: siempre `''` salvo que lo llene un robot. */
  website: string;
  unit?: string;
}

/** Error HTTP de la API pública: estado (0 = sin red), cuerpo JSON si lo hubo y `Retry-After`. */
export class PublicApiError extends Error {
  status: number;
  data: unknown;
  retryAfter: number | null;

  constructor(status: number, data: unknown = null, retryAfter: number | null = null) {
    super(`API pública: ${status}`);
    this.name = 'PublicApiError';
    this.status = status;
    this.data = data;
    this.retryAfter = retryAfter;
  }
}

async function request<T>(key: string, path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { [PUBLIC_KEY_HEADER]: key, Accept: 'application/json' };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(`${getApiUrl()}/api/public/v1/${path}`, {
      method: init.method ?? 'GET',
      headers,
      credentials: 'omit',
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new PublicApiError(0);
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const retry = Number(response.headers.get('Retry-After'));
    throw new PublicApiError(response.status, data, Number.isFinite(retry) && retry > 0 ? retry : null);
  }
  return data as T;
}

const projectPath = (code: string) => `projects/${encodeURIComponent(code)}`;

export const publicAPI = {
  projects: (key: string) => request<PublicProject[]>(key, 'projects/'),
  units: (key: string, code: string) =>
    request<{ project: PublicProject; units: PublicUnit[] }>(key, `${projectPath(code)}/units/`),
  inquire: (key: string, code: string, body: PublicInquiryBody) =>
    request<{ detail: string }>(key, `${projectPath(code)}/inquiries/`, { method: 'POST', body }),
};
