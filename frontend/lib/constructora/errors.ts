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
  venta_cerrada: 'La venta está cancelada, entregada o ya no tiene nada por cobrar: no admite esta operación.',
  muy_pronto: 'El balance se acaba de enviar por ese canal. Espera un par de minutos para enviarlo de nuevo.',
  separacion_pendiente:
    'La separación todavía no está saldada: el plan nuevo debe incluir una sola separación por lo que falta.',
  sin_motivo: 'Indica el motivo.',
  modo_invalido: 'El reacomodo debe traer tramos o cuota por cuota, no los dos.',
  linea_invalida:
    'Hay una línea que no vale: cada una debe ser un pago extra o una cuota (separación o firma sólo si siguen pendientes), mayor que cero y exacta al centavo.',
  suma_distinta: 'El plan nuevo no suma lo que falta del inicial. Ajusta los montos hasta que la diferencia sea 0.00.',
  items_con_historia:
    'Hay pagos pendientes con pagos anulados que no se pueden eliminar: el plan nuevo debe tener más líneas.',
  zelle_destino: 'Un pago por Zelle entra siempre a una cuenta de banco.',
  comprobante_invalido: 'El comprobante debe ser un PDF o una imagen (png, jpg, jpeg, webp) de hasta 10 MB.',
  moneda_no_aceptada: 'Esta constructora no recibe pagos en esa moneda. Cambia la moneda del pago.',
  elige_cuotas: 'Elige a qué cuotas se aplica el pago.',
  excede: 'El pago excede lo pendiente de la venta.',
  cuenta_invalida: 'La cuenta de banco no sirve para este pago: debe estar activa y ser de la misma moneda.',
  items_invalidos: 'Las cuotas elegidas ya no están pendientes en esta venta. Vuelve a elegirlas.',
  tasa_invalida: 'La tasa debe ser mayor que 0 y tener como máximo 4 decimales.',
  monto_invalido: 'El monto debe ser mayor que cero y tener como máximo 2 decimales.',
  fecha_invalida: 'La fecha del pago no puede ser futura.',
  moneda_invalida: 'La moneda del pago debe ser US$ o RD$.',
  metodo_invalido: 'El método de pago no es válido para este destino.',
  destino_invalido: 'El destino del pago no es válido para este método.',
  pago_anulado: 'El pago está anulado.',
  no_es_deposito: 'Sólo se confirman los pagos que entraron al banco.',
  ya_confirmado: 'El depósito ya estaba confirmado.',
  sin_comprobante: 'El pago no tiene comprobante.',
  demasiadas_fotos: 'Un proyecto admite como máximo 12 fotos en la galería. Quita alguna para subir otra.',
  orden_invalido: 'El orden de las fotos ya no coincide con la galería. Recarga e intenta de nuevo.',
  demasiadas_filas: 'Hay demasiadas filas para exportar. Filtra por proyecto, estado o búsqueda y vuelve a intentar.',
};

const WITH_DETAIL = new Set(['separacion_pendiente']);

type ErrorBody = { code?: unknown; detail?: unknown };

function bodyOf(err: unknown): ErrorBody | null {
  const data = (err as { response?: { data?: unknown } } | null)?.response?.data;
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as ErrorBody) : null;
}

export function constructoraError(err: unknown, fallback?: string): string {
  const body = bodyOf(err);
  const code = body?.code;
  if (typeof code === 'string' && CODE_MESSAGES[code]) {
    // El detalle de estos códigos trae un dato que el texto fijo no tiene (cuánto le falta a la separación).
    const detail = WITH_DETAIL.has(code) && typeof body?.detail === 'string' ? body.detail.trim() : '';
    return detail ? `${CODE_MESSAGES[code]} ${detail}` : CODE_MESSAGES[code];
  }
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
