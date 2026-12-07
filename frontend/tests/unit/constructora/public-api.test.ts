import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicApiError, publicAPI } from '@/lib/api/constructora-public';

const KEY = 'pk_live_' + 'a'.repeat(32);

function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  localStorage.setItem('access_token', 'jwt-del-staff');
  fetchMock = vi.fn(async () => reply(200, []));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('publicAPI (fetch propio, sin sesión)', () => {
  it('projects: GET a /api/public/v1/projects/ con la clave, sin Authorization ni cookies', async () => {
    await publicAPI.projects(KEY);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/public\/v1\/projects\/$/);
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.credentials).toBe('omit');
    const headers = new Headers(init.headers);
    expect(headers.get('X-CrediFlux-Key')).toBe(KEY);
    expect(headers.has('Authorization')).toBe(false);
  });

  it('units: codifica el código del proyecto', async () => {
    fetchMock.mockResolvedValue(reply(200, { project: {}, units: [] }));
    await publicAPI.units(KEY, 'GA B/3');
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/public\/v1\/projects\/GA%20B%2F3\/units\/$/);
  });

  it('inquire: POST JSON con el campo trampa vacío, sin Authorization', async () => {
    fetchMock.mockResolvedValue(reply(201, { detail: 'Solicitud recibida.' }));
    await publicAPI.inquire(KEY, 'GAB3', { name: 'Ana', phone: '8295550142', email: '', message: '', website: '', unit: 'u1' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/projects\/GAB3\/inquiries\/$/);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('omit');
    const headers = new Headers(init.headers);
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.has('Authorization')).toBe(false);
    expect(JSON.parse(init.body)).toMatchObject({ name: 'Ana', website: '', unit: 'u1' });
  });

  it('un error trae estado, cuerpo y Retry-After', async () => {
    fetchMock.mockResolvedValue(reply(429, { detail: 'Throttled' }, { 'Retry-After': '120' }));
    const err = await publicAPI.projects(KEY).catch((e) => e);
    expect(err).toBeInstanceOf(PublicApiError);
    expect(err).toMatchObject({ status: 429, retryAfter: 120, data: { detail: 'Throttled' } });
  });

  it('un cuerpo que no es JSON no rompe el error', async () => {
    fetchMock.mockResolvedValue(new Response('<html>', { status: 502 }));
    const err = await publicAPI.projects(KEY).catch((e) => e);
    expect(err).toMatchObject({ status: 502, data: null });
  });

  it('un fallo de red es un PublicApiError con estado 0', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const err = await publicAPI.projects(KEY).catch((e) => e);
    expect(err).toBeInstanceOf(PublicApiError);
    expect(err.status).toBe(0);
  });
});
