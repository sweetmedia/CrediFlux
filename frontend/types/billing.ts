// ============================================================
// Billing / Facturación Electrónica Types
// ============================================================

// e-CF Types
export type ECFType = '31' | '32' | '33' | '34' | '41' | '43' | '44' | '45' | '46' | '47';

export const ECF_TYPE_LABELS: Record<ECFType, string> = {
  '31': 'Factura de Crédito Fiscal',
  '32': 'Factura de Consumo',
  '33': 'Nota de Débito',
  '34': 'Nota de Crédito',
  '41': 'Compras',
  '43': 'Gastos Menores',
  '44': 'Regímenes Especiales',
  '45': 'Gubernamental',
  '46': 'Exportaciones',
  '47': 'Pagos al Exterior',
};

// Invoice Status
export type InvoiceStatus =
  | 'draft'
  | 'generated'
  | 'signed'
  | 'queued'
  | 'submitted'
  | 'accepted'
  | 'conditionally_accepted'
  | 'rejected'
  | 'cancelled';

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  draft: 'Borrador',
  generated: 'XML Generado',
  signed: 'Firmado',
  queued: 'Por emitir',
  submitted: 'Enviado a DGII',
  accepted: 'Aceptado',
  conditionally_accepted: 'Aceptado Condicional',
  rejected: 'Rechazado',
  cancelled: 'Anulado',
};

export const INVOICE_STATUS_COLORS: Record<InvoiceStatus, string> = {
  draft: 'bg-slate-100 text-slate-700',
  generated: 'bg-blue-100 text-blue-700',
  signed: 'bg-indigo-100 text-indigo-700',
  queued: 'bg-amber-100 text-amber-700',
  submitted: 'bg-yellow-100 text-yellow-700',
  accepted: 'bg-green-100 text-green-700',
  conditionally_accepted: 'bg-orange-100 text-orange-700',
  rejected: 'bg-red-100 text-red-700',
  cancelled: 'bg-slate-100 text-slate-500',
};

// Payment Methods
export type PaymentMethod = '01' | '02' | '03' | '04' | '05' | '06' | '07';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  '01': 'Efectivo',
  '02': 'Cheque / Transferencia',
  '03': 'Tarjeta de Crédito/Débito',
  '04': 'Venta a Crédito',
  '05': 'Permuta',
  '06': 'Nota de Crédito',
  '07': 'Mixto',
};

// ITBIS Rates
export type ITBISRate = '18' | '16' | '0';

export const ITBIS_RATE_LABELS: Record<ITBISRate, string> = {
  '18': '18% (General)',
  '16': '16% (Reducida)',
  '0': '0% (Exento)',
};

// DGII Environment
export type DGIIEnvironment = 'testecf' | 'certecf' | 'ecf';

export const DGII_ENV_LABELS: Record<DGIIEnvironment, string> = {
  testecf: 'Pre-Certificación',
  certecf: 'Certificación',
  ecf: 'Producción',
};

// ============================================================
// Models
// ============================================================

export interface DigitalCertificate {
  id: string;
  name: string;
  issuer: string;
  serial_number: string;
  valid_from: string | null;
  valid_until: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface FiscalSequence {
  id: string;
  ecf_type: ECFType;
  ecf_type_display: string;
  prefix: string;
  range_from: number;
  range_to: number;
  current_number: number;
  expiration_date: string | null;
  is_active: boolean;
  authorization_number: string;
  available_count: number;
  is_exhausted: boolean;
  created_at: string;
  updated_at: string;
}

export interface InvoiceItem {
  id: string;
  line_number: number;
  description: string;
  quantity: number;
  unit_price: number;
  unit_price_currency: string;
  discount_amount: number;
  discount_amount_currency: string;
  itbis_rate: ITBISRate;
  itbis_amount: number;
  itbis_amount_currency: string;
  total: number;
  total_currency: string;
}

// e-CF providers (Tenant.ecf_provider)
export type ECFProviderKey = 'nexconnect' | 'direct' | 'dgmax' | 'ef2' | 'none';

export type InvoiceOrigin = 'manual' | 'cobro' | 'reverso';

export const INVOICE_ORIGIN_LABELS: Record<InvoiceOrigin, string> = {
  manual: 'Manual',
  cobro: 'Por cobro',
  reverso: 'Reverso de cobro',
};

/** Fila de «Por emitir» y «Con problemas» de `GET /api/billing/invoices/pendientes/`. */
export interface PendienteFactura {
  id: string;
  encf_number: string | null;
  ecf_type: ECFType;
  origin: InvoiceOrigin;
  status: InvoiceStatus;
  total: string;
  total_currency: string;
  emit_attempts: number;
  next_attempt_at: string | null;
  last_error: string;
  payment: { id: string; payment_number: string } | null;
  loan: { id: string; numero: string } | null;
  customer: { id: string; nombre: string } | null;
}

/** Cobro completado que debería tener comprobante y no lo tiene. */
export interface PendienteCobro {
  id: string;
  payment_number: string;
  payment_date: string;
  facturable: string;
  moneda: string;
  motivo: 'otra_moneda' | 'sin_comprobante';
  /** Factura hecha a mano enlazada al cobro que aún no se emitió (se abre en vez de crear otra). */
  borrador: string | null;
}

export interface PendientesEcf {
  por_emitir: PendienteFactura[];
  con_problemas: PendienteFactura[];
  sin_comprobante: PendienteCobro[];
  /** Con problemas + sin comprobante (no incluye por emitir). */
  total: number;
}

export interface InvoiceCreditNote {
  id: string;
  ecf_type: ECFType;
  encf_number: string;
  status: InvoiceStatus;
  status_display: string;
  created_at: string;
}

export interface Invoice {
  id: string;
  encf_number: string | null;
  ecf_type: ECFType;
  ecf_type_display: string;
  fiscal_sequence: string | null;
  security_code: string;
  status: InvoiceStatus;
  status_display: string;
  /** Quién originó el comprobante: el usuario, un cobro o el reverso de un cobro. */
  origin?: InvoiceOrigin;
  /** Flujo de emisión: 'nexconnect' = Emitir en un paso; 'direct' = XML → Firmar → Enviar. */
  ecf_provider: ECFProviderKey;
  /** La DGII ya resolvió la factura (aceptada, condicional, rechazada o anulada). */
  is_final: boolean;
  dgii_error_message: string;
  /** Notas de crédito/débito que referencian esta factura (p. ej. la E34 de anulación). */
  credit_notes: InvoiceCreditNote[];
  // Emisor
  emisor_rnc: string;
  emisor_razon_social: string;
  // Comprador
  comprador_rnc: string;
  comprador_razon_social: string;
  // Links
  loan: string | null;
  payment: string | null;
  /** Sólo en el listado: número del recibo del cobro. */
  payment_number?: string | null;
  customer: string;
  reference_invoice: string | null;
  // Dates
  issue_date: string;
  due_date: string | null;
  payment_method: PaymentMethod;
  payment_method_display: string;
  // Totals
  subtotal: number;
  subtotal_currency: string;
  total_itbis: number;
  total_itbis_currency: string;
  total_discount: number;
  total_discount_currency: string;
  total: number;
  total_currency: string;
  // DGII
  dgii_trackid: string;
  dgii_status: string;
  dgii_response: any;
  dgii_submitted_at: string | null;
  // XML
  xml_content: string;
  signed_xml: string;
  certificate: string | null;
  // Items
  items: InvoiceItem[];
  // Meta
  notes: string;
  created_at: string;
  updated_at: string;
  created_by: string | null;
}

export interface InvoiceCreate {
  ecf_type: ECFType;
  customer: string;
  loan?: string;
  payment?: string;
  issue_date: string;
  due_date?: string;
  payment_method: PaymentMethod;
  reference_invoice?: string;
  notes?: string;
  items: InvoiceItemCreate[];
}

export interface InvoiceItemCreate {
  line_number: number;
  description: string;
  quantity: number;
  unit_price: number;
  unit_price_currency?: string;
  discount_amount?: number;
  itbis_rate: ITBISRate;
}

export interface ECFSubmission {
  id: string;
  invoice: string;
  action: 'submit' | 'query_status' | 'query_result' | 'cancel' | 'webhook';
  action_display: string;
  environment: DGIIEnvironment;
  environment_display: string;
  trackid: string;
  response_status: string;
  response_body: any;
  http_status_code: number | null;
  error_message: string;
  submitted_at: string;
}

// ============================================================
// Statistics
// ============================================================

export interface BillingStatistics {
  total_invoices: number;
  draft_count: number;
  submitted_count: number;
  accepted_count: number;
  rejected_count: number;
  total_billed: number;
  total_itbis: number;
}

// ============================================================
// e-CF provider configuration
// ============================================================

export interface ECFProviderChoice<T extends string = string> {
  value: T;
  label: string;
}

export type ECFModoEmision = 'inmediato' | 'cierre_dia';

export interface ECFProviderConfig {
  ecf_provider: ECFProviderKey;
  dgii_environment: DGIIEnvironment;
  has_api_key: boolean;
  /** Prefijo y últimos 4 de la key guardada (`nxc_live_••••4f2a`); nunca la key completa. null si no hay key. */
  api_key_hint: string | null;
  /** null si no hay key o no es de NexConnect. */
  is_test_key: boolean | null;
  webhook_registered: boolean;
  /** Emisión automática del e-CF de cada cobro (interés y mora). */
  ecf_auto_emision: boolean;
  ecf_modo_emision: ECFModoEmision;
  /** `HH:MM:SS`, hora local de la empresa del lote del día (modo `cierre_dia`). */
  ecf_hora_cierre: string;
  /** Solo lectura: desde cuándo está activa; null si nunca se activó. */
  ecf_auto_desde: string | null;
  ecf_provider_choices: ECFProviderChoice<ECFProviderKey>[];
  dgii_environment_choices: ECFProviderChoice<DGIIEnvironment>[];
}

export interface ECFProviderConfigUpdate {
  ecf_provider?: ECFProviderKey;
  dgii_environment?: DGIIEnvironment;
  /** Solo escritura: nunca vuelve en la respuesta. */
  api_key?: string;
  clear_api_key?: boolean;
  ecf_auto_emision?: boolean;
  ecf_modo_emision?: ECFModoEmision;
  /** `HH:MM` o `HH:MM:SS`. */
  ecf_hora_cierre?: string;
}

export interface ECFProviderStatus {
  provider?: string;
  status: 'online' | 'offline' | 'error' | 'not_configured';
  environment?: string;
  organization?: string | null;
  test_key?: boolean;
  http_code?: number | null;
  error?: string;
  /** Ausentes en `not_configured`. La prueba no se guarda: se ve hasta recargar. */
  latency_ms?: number;
  checked_at?: string;
  ultimo_ecf?: { encf: string; fecha: string } | null;
}
