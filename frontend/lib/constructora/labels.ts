/** Etiquetas en español de los estados, métodos, destinos, orígenes y canales del módulo. */
import type {
  CommissionEarnedOn, CommissionStatus, CommissionType, Currency, LeadSource, LeadStatus,
  NotificationChannel, NotificationKind, NotificationStatus, NotifyChannel, PaymentDestination,
  PaymentMethod, PaymentStatus, PlanItemKind, PlanItemStatus, ProjectStatus, RateSource,
  SaleStatus, SellerKind, UnitStatus,
} from '@/types/constructora';

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  planificado: 'Planificado',
  en_venta: 'En venta',
  cerrado: 'Cerrado',
};

export const UNIT_STATUS_LABELS: Record<UnitStatus, string> = {
  disponible: 'Disponible',
  bloqueada: 'Bloqueada',
  vendida: 'Vendida',
};

export const SALE_STATUS_LABELS: Record<SaleStatus, string> = {
  borrador: 'Borrador',
  separada: 'Separada',
  activa: 'Activa',
  inicial_saldado: 'Inicial saldado',
  entregada: 'Entregada',
  cancelada: 'Cancelada',
};

export const ITEM_KIND_LABELS: Record<PlanItemKind, string> = {
  separacion: 'Separación',
  firma: 'Firma',
  adicional: 'Pago extra',
  cuota: 'Cuota',
  entrega: 'Saldo a la entrega',
};

export const ITEM_STATUS_LABELS: Record<PlanItemStatus, string> = {
  pendiente: 'Pendiente',
  parcial: 'Parcial',
  pagado: 'Pagado',
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  completado: 'Completado',
  anulado: 'Anulado',
};

export const METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  transfer: 'Transferencia',
  deposit: 'Depósito',
  check: 'Cheque',
  card: 'Tarjeta',
  zelle: 'Zelle',
};

export const DESTINATION_LABELS: Record<PaymentDestination, string> = {
  caja: 'Caja',
  banco: 'Banco',
};

export const RATE_SOURCE_LABELS: Record<RateSource, string> = {
  bcrd: 'Banco Central',
  manual: 'Manual',
  none: 'Sin conversión',
};

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  nuevo: 'Nuevo',
  contactado: 'Contactado',
  convertido: 'Convertido',
  descartado: 'Descartado',
};

export const LEAD_SOURCE_LABELS: Record<LeadSource, string> = {
  web: 'Web',
  oficina: 'Oficina',
  whatsapp: 'WhatsApp',
  otro: 'Otro',
};

export const COMMISSION_STATUS_LABELS: Record<CommissionStatus, string> = {
  pendiente: 'Pendiente',
  ganada: 'Ganada',
  pagada: 'Pagada',
  cancelada: 'Cancelada',
};

export const SELLER_KIND_LABELS: Record<SellerKind, string> = {
  externo: 'externo',
  oficina: 'oficina',
};

export const COMMISSION_TYPE_LABELS: Record<CommissionType, string> = {
  porcentaje: 'Porcentaje del precio',
  fijo: 'Monto fijo',
};

export const COMMISSION_EARNED_ON_LABELS: Record<CommissionEarnedOn, string> = {
  al_firmar: 'Al firmar',
  al_saldar_inicial: 'Al saldar la inicial',
  manual: 'Manual',
};

export const NOTIFY_CHANNEL_LABELS: Record<NotifyChannel, string> = {
  email: 'Correo',
  whatsapp: 'WhatsApp',
  ambos: 'Correo y WhatsApp',
};

export const CHANNEL_LABELS: Record<NotificationChannel, string> = {
  email: 'Correo',
  whatsapp: 'WhatsApp',
};

export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  pago: 'Pago recibido',
  balance: 'Balance de cuotas',
  recordatorio: 'Recordatorio de vencimiento',
};

export const NOTIFICATION_STATUS_LABELS: Record<NotificationStatus, string> = {
  enviado: 'Enviado',
  fallido: 'Fallido',
  omitido: 'Omitido',
};

export const CURRENCY_LABELS: Record<Currency, string> = {
  USD: 'US$ (dólares)',
  DOP: 'RD$ (pesos)',
};

/** Etiqueta de `value` en `labels`; el valor mismo si el servidor manda uno que no conocemos. */
export function labelOf<K extends string>(labels: Record<K, string>, value: string | null | undefined): string {
  if (!value) return '';
  return (labels as Record<string, string>)[value] ?? value;
}
