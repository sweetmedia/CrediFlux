export interface ApiErrorResult {
  fields: Record<string, string>;
  summary: string | null;
  code?: string;
}

const NETWORK_MESSAGE = 'No se pudo conectar con el servidor.';
const GENERIC_MESSAGE = 'No se pudo completar la operación.';

function toText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (Array.isArray(value)) {
    const parts = value.map(toText).filter((v): v is string => !!v);
    return parts.length ? parts.join(' ') : null;
  }
  if (value && typeof value === 'object') {
    const parts = Object.values(value as Record<string, unknown>)
      .map(toText)
      .filter((v): v is string => !!v);
    return parts.length ? parts.join(' ') : null;
  }
  return null;
}

/**
 * Convierte un error de axios/DRF en mensajes por campo y un resumen en español.
 * Nunca expone la llave cruda: sin etiqueta conocida se usa «Dato».
 */
export function apiFieldErrors(err: unknown, labels: Record<string, string>): ApiErrorResult {
  const response = (err as { response?: { data?: unknown } } | null)?.response;
  if (!response) return { fields: {}, summary: NETWORK_MESSAGE };

  const data = response.data;
  if (typeof data === 'string') return { fields: {}, summary: data.trim() && data.length < 300 && !data.includes('<') ? data : GENERIC_MESSAGE };
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { fields: {}, summary: toText(data) ?? GENERIC_MESSAGE };
  }

  const body = data as Record<string, unknown>;
  const code = typeof body.code === 'string' ? body.code : undefined;
  const codeIsString = code !== undefined;
  const fields: Record<string, string> = {};
  const parts: string[] = [];

  for (const [key, value] of Object.entries(body)) {
    if (key === 'code' && codeIsString) continue;
    const text = toText(value);
    if (!text) continue;
    if (key === 'detail' || key === 'non_field_errors') {
      parts.push(text);
      continue;
    }
    fields[key] = text;
    parts.push(`${labels[key] ?? 'Dato'}: ${text}`);
  }

  const result: ApiErrorResult = { fields, summary: parts.length ? parts.join(' · ') : GENERIC_MESSAGE };
  if (code) result.code = code;
  return result;
}
