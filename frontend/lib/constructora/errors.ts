/**
 * Mensaje para el usuario de un error del módulo. Manda `code` (tabla de abajo); luego el
 * `detail` del servidor; luego el mensaje genérico del cliente (`getApiErrorMessage`).
 * Un `code` que sea una lista (así responde la autorización TOTP: «Quedan N intentos») se
 * muestra tal cual, igual que en `ReversePaymentDialog`.
 */
import { getApiErrorMessage } from '@/lib/api/client';

export const CODE_MESSAGES: Record<string, string> = {
  efectivo_moneda:
    'La caja sólo recibe efectivo en RD$. El efectivo en dólares entra como depósito a una cuenta en US$.',
  sin_tasa:
    'El pago es en otra moneda que la del proyecto: indica la tasa de cambio del pago.',
  tasa_sin_permiso: 'No tienes permiso para cambiar la tasa del pago. Usa la tasa del día.',
  sin_turno: 'No hay un turno de caja abierto. Abre tu turno para mover efectivo.',
  ya_anulado: 'El pago ya está anulado.',
  venta_entregada: 'La venta ya fue entregada: no se puede anular un pago.',
  venta_cerrada: 'La venta está cancelada o en borrador: no se envía el balance.',
  muy_pronto: 'El balance se acaba de enviar por ese canal. Espera un par de minutos para enviarlo de nuevo.',
  separacion_pendiente:
    'La separación todavía no está saldada: el plan nuevo debe incluir una sola separación por lo que falta.',
  sin_motivo: 'Indica el motivo.',
};

type ErrorBody = { code?: unknown; detail?: unknown };

function bodyOf(err: unknown): ErrorBody | null {
  const data = (err as { response?: { data?: unknown } } | null)?.response?.data;
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as ErrorBody) : null;
}

export function constructoraError(err: unknown, fallback?: string): string {
  const body = bodyOf(err);
  const code = body?.code;
  if (typeof code === 'string' && CODE_MESSAGES[code]) return CODE_MESSAGES[code];
  if (Array.isArray(code) && typeof code[0] === 'string' && code[0]) return code[0];
  if (typeof body?.detail === 'string' && body.detail) return body.detail;
  return getApiErrorMessage(err, fallback);
}

/** Si `err` es un 403, el texto que dice qué permiso falta para leer `what`; si no, null. */
export function forbiddenMessage(err: unknown, permission: string, what: string): string | null {
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  return status === 403 ? `Te falta el permiso «${permission}» para ver ${what}.` : null;
}

/** El 404 de una lectura (el registro ya no existe). */
export const isNotFound = (err: unknown) => (err as { response?: { status?: number } } | null)?.response?.status === 404;
