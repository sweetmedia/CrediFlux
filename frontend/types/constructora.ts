/**
 * Tipos del módulo Constructora. Los nombres de campo salen de
 * `backend/apps/constructora/serializers.py`; los montos llegan como texto decimal
 * (nunca se suman como número: ver `lib/constructora/money.ts`).
 */

export type Currency = 'USD' | 'DOP';

export type ProjectStatus = 'planificado' | 'en_venta' | 'cerrado';
export type NotifyChannel = 'email' | 'whatsapp' | 'ambos';
export type CommissionType = 'porcentaje' | 'fijo';
export type CommissionEarnedOn = 'al_firmar' | 'al_saldar_inicial' | 'manual';
export type UnitStatus = 'disponible' | 'bloqueada' | 'vendida';
export type SellerKind = 'externo' | 'oficina';
export type SaleStatus = 'borrador' | 'separada' | 'activa' | 'inicial_saldado' | 'entregada' | 'cancelada';
export type PlanItemKind = 'separacion' | 'firma' | 'adicional' | 'cuota' | 'entrega';
export type PlanItemStatus = 'pendiente' | 'parcial' | 'pagado';
export type PaymentMethod = 'cash' | 'transfer' | 'deposit' | 'check' | 'card' | 'zelle';
export type PaymentDestination = 'caja' | 'banco';
export type PaymentStatus = 'completado' | 'anulado';
export type RateSource = 'bcrd' | 'manual' | 'none';
export type LeadSource = 'web' | 'oficina' | 'whatsapp' | 'otro';
export type LeadStatus = 'nuevo' | 'contactado' | 'convertido' | 'descartado';
export type CommissionStatus = 'pendiente' | 'ganada' | 'pagada' | 'cancelada';
export type NotificationKind = 'pago' | 'balance' | 'recordatorio';
export type NotificationChannel = 'email' | 'whatsapp';
export type NotificationStatus = 'enviado' | 'fallido' | 'omitido';

/** Foto de la galería del proyecto; `url` va firmada y caduca (se vuelve a pedir el proyecto). */
export interface ProjectPhoto {
  id: string;
  url: string;
  caption: string;
  order: number;
}

export interface Project {
  id: string;
  name: string;
  code: string;
  location: string;
  photo: string | null;
  currency: Currency;
  status: ProjectStatus;
  delivery_date: string | null;
  default_initial_pct: string;
  default_reservation: string;
  default_signing: string;
  default_installments: number;
  base_price: string | null;
  price_per_floor: string | null;
  min_installment: string | null;
  publish_price: boolean;
  notify_channel: NotifyChannel;
  commission_enabled: boolean;
  commission_type: CommissionType | '';
  commission_value: string | null;
  commission_earned_on: CommissionEarnedOn | '';
  notify_buyer: boolean;
  /** Galería en orden; la primera es la portada de la galería (`photo` es la portada del proyecto). */
  photos: ProjectPhoto[];
  created_at: string;
  updated_at: string;
}

/** Fila de `projects/summary/`; los campos de ventas son null sin `constructora.sales.view`. */
export interface ProjectSummary {
  project: string;
  currency: Currency;
  units: { total: number; disponible: number; bloqueada: number; vendida: number };
  min_available_price: string | null;
  sold_amount: string | null;
  active_sales: number | null;
  receivable: string | null;
  overdue_amount: string | null;
  overdue_count: number | null;
}

export interface Building {
  id: string;
  project: string;
  name: string;
  floors: number;
  created_at: string;
  updated_at: string;
}

export interface UnitType {
  id: string;
  project: string;
  name: string;
  area_m2: string;
  bedrooms: number;
  bathrooms: string;
  floor_plan: string | null;
  thumbnail: string | null;
  created_at: string;
  updated_at: string;
}

export interface Unit {
  id: string;
  project: string;
  building: string;
  building_name: string;
  floor: number;
  number: string;
  unit_type: string;
  unit_type_name: string;
  area_m2: string;
  list_price: string;
  currency: Currency;
  photo: string | null;
  floor_plan: string | null;
  effective_floor_plan: string | null;
  status: UnitStatus;
  created_at: string;
  updated_at: string;
}

export interface BulkUnitsBody {
  positions: { suffix: string; unit_type: string }[];
  floors?: number[];
}

export interface BulkUnitsResult {
  created: number;
  skipped: number;
}

export interface PlanItem {
  id: string;
  kind: PlanItemKind;
  order: number;
  due_date: string;
  amount: string;
  paid_amount: string;
  pending: string;
  status: PlanItemStatus;
}

export interface PaymentAllocation {
  position: number;
  item: string;
  item_kind: PlanItemKind;
  item_order: number;
  amount: string;
}

export interface SalePayment {
  id: string;
  number: string;
  sale: string;
  date: string;
  amount: string;
  currency: Currency;
  rate: string | null;
  rate_source: RateSource;
  rate_edited: boolean;
  rate_original: string | null;
  converted_amount: string;
  converted_currency: Currency;
  method: PaymentMethod;
  reference: string;
  destination: PaymentDestination;
  bank_account: string | null;
  deposit_confirmed: boolean;
  deposit_confirmed_by: number | null;
  deposit_confirmed_at: string | null;
  status: PaymentStatus;
  voided_at: string | null;
  void_reason: string;
  allocations: PaymentAllocation[];
  created_by: number | null;
  created_at: string;
  has_voucher: boolean;
  /** Sólo el nombre del archivo; se baja por `payments/{id}/voucher/`. */
  voucher_name: string | null;
}

export interface SaleCommissionSummary {
  id: string;
  seller: string;
  kind: CommissionType;
  value: string;
  amount: string;
  currency: Currency;
  amount_edited: boolean;
  earned_on: CommissionEarnedOn;
  status: CommissionStatus;
  earned_at: string | null;
  paid_at: string | null;
}

export interface CoBuyerDetail {
  id: string;
  name: string;
  id_type: string;
  id_number: string;
  phone: string;
  email: string;
}

/** Fila de `sellers/`: un vendedor, sea del equipo (`user`) o alguien que no entra al sistema. */
export interface Seller {
  id: string;
  /** Su usuario del equipo; `null` si no entra al sistema. */
  user: number | null;
  name: string;
  kind: SellerKind;
  active_sales: number;
  /** Tiene usuario y el usuario está activo. */
  has_access: boolean;
  /** Puede figurar en ventas nuevas (no se dio de baja ni su usuario tampoco). */
  is_active: boolean;
  /** Lo que marca su ficha («sigue vendiendo»), sin mirar a su usuario. */
  is_selling: boolean;
  notes: string;
  /** Correo de contacto; si no tiene, el de su usuario. */
  email: string;
  /** Foto de perfil (URL firmada) o `null`. */
  photo: string | null;
  /** Documento, contacto y cuenta: vacíos para quien no tiene `constructora.settings`. */
  id_type: SellerIdType | '';
  id_number: string;
  phone: string;
  address: string;
  bank_name: string;
  bank_account_type: 'ahorros' | 'corriente' | '';
  bank_account_number: string;
}

/** Alguien del equipo que todavía no es vendedor (`sellers/candidates/`). */
export interface SellerCandidate {
  id: number;
  name: string;
  email: string;
}

export type SellerIdType = 'cedula' | 'rnc' | 'passport';

/** Cuerpo del POST (alta) y del PUT (lo reemplaza entero). Sin `user` hace falta `name`. */
export type SellerBody = Pick<Seller, 'kind' | 'notes' | 'email' | 'id_type' | 'id_number' | 'phone' | 'address' | 'bank_name' | 'bank_account_type' | 'bank_account_number' | 'name' | 'is_active'> & { user?: number | null };

/** Borrador del asistente «Nueva venta»; `data` es JSON opaco para el servidor (objeto de hasta 20 KB). */
export interface SaleDraft {
  id: string;
  label: string;
  data: Record<string, unknown>;
  lead: string | null;
  created_at: string;
  updated_at: string;
}

export interface SaleDraftBody {
  label: string;
  data: Record<string, unknown>;
  lead?: string | null;
}

/** Fila de `sales/` (listado). */
export interface Sale {
  id: string;
  number: string;
  customer: string;
  customer_name: string;
  unit: string;
  unit_number: string;
  building_name: string;
  project: string;
  project_code: string;
  project_name: string;
  seller: string;
  seller_name: string;
  seller_kind: SellerKind;
  /** Segundo comprador (opcional). */
  co_buyer: string | null;
  co_buyer_detail: CoBuyerDetail | null;
  promise_signed_on: string | null;
  /** Sólo en `separada` y con `hold_days` > 0; null si el bloqueo no vence. */
  hold_expires_on: string | null;
  hold_expired: boolean;
  reservation_date: string;
  agreed_price: string;
  initial_pct: string;
  initial_amount: string;
  delivery_balance: string;
  currency: Currency;
  status: SaleStatus;
  paid_total: string;
  pending_total: string;
  overdue_amount: string;
  overdue_count: number;
  /** Fecha del ítem cobrable pendiente más antiguo; puede estar en el pasado. */
  next_due_date: string | null;
  cancel_reason: string;
  cancelled_at: string | null;
  cancelled_by: number | null;
  created_at: string;
  updated_at: string;
}

/** Próximo recordatorio al comprador; `null` si está apagado o no queda nada por avisar. */
export interface NextReminder {
  item: string;
  item_label: string | null;
  /** Fecha en que se envía (`due_date` − `reminder_days`). */
  date: string;
}

export interface SaleDetail extends Sale {
  notify_buyer: boolean;
  next_reminder: NextReminder | null;
  items: PlanItem[];
  payments: SalePayment[];
  /** null sin `constructora.commissions.view` o sin comisión. */
  commission: SaleCommissionSummary | null;
}

export interface PlanRevision {
  id: string;
  version: number;
  reason: string;
  previous_items: Pick<PlanItem, 'id' | 'kind' | 'order' | 'due_date' | 'amount' | 'paid_amount' | 'status'>[];
  created_by: number | null;
  created_by_name: string | null;
  created_at: string;
}

export interface SaleNotification {
  id: string;
  sale: string;
  payment: string | null;
  payment_number: string | null;
  /** Cuota del recordatorio (sólo `kind` `recordatorio`). */
  item: string | null;
  item_label: string | null;
  kind: NotificationKind;
  channel: NotificationChannel;
  status: NotificationStatus;
  to: string;
  detail: string;
  created_by: number | null;
  created_at: string;
}

export interface Lead {
  id: string;
  project: string;
  project_name: string;
  unit: string | null;
  unit_label: string | null;
  name: string;
  phone: string;
  email: string;
  message: string;
  source: LeadSource;
  origin: string;
  status: LeadStatus;
  assigned_to: number | null;
  assigned_to_name: string | null;
  sale: string | null;
  sale_number: string | null;
  contacted_at: string | null;
  discard_reason: string;
  created_at: string;
  updated_at: string;
}

export interface Commission {
  id: string;
  sale: string;
  sale_number: string;
  customer_name: string;
  /** Id de la unidad vendida. */
  unit: string;
  unit_label: string;
  project: string;
  project_name: string;
  seller: string;
  seller_name: string;
  seller_kind: SellerKind;
  kind: CommissionType;
  value: string;
  base: string;
  amount: string;
  currency: Currency;
  amount_edited: boolean;
  earned_on: CommissionEarnedOn;
  status: CommissionStatus;
  earned_at: string | null;
  paid_at: string | null;
  paid_reference: string;
  paid_destination: PaymentDestination | '';
  bank_account: string | null;
  cancel_reason: string;
  created_at: string;
  updated_at: string;
}

export interface CommissionSummaryBucket {
  count: number;
  amount: string;
}

/** Totales por vendedor y moneda (nunca mezcla US$ con RD$). */
export interface CommissionSummaryRow {
  seller: string;
  seller_name: string;
  seller_kind: SellerKind;
  currency: Currency;
  pendiente: CommissionSummaryBucket;
  ganada: CommissionSummaryBucket;
  pagada: CommissionSummaryBucket;
}

/** De dónde sale la tasa de un pago: automática, siempre venta, siempre compra, o sólo la que pone la oficina. */
export type RateSide = 'auto' | 'sell' | 'buy' | 'manual';

/** `settings/` (con `constructora.settings`): todo lo de `ConstructoraRules` más la clave, los orígenes y los avisos. */
export interface ConstructoraSettings {
  public_key: string;
  public_key_rotated_at: string | null;
  allowed_origins: string[];
  inquiry_emails: string[];
  inquiry_phones: string[];
  accepted_currencies: Currency[];
  allocate_oldest_first: boolean;
  rate_side: RateSide;
  show_rate_credit: boolean;
  promise_clauses: string;
  cancel_requires_totp: boolean;
  replan_requires_reason: boolean;
  commission_pay_requires_totp: boolean;
  hold_days: number;
  reminder_enabled: boolean;
  reminder_days: number;
}

/**
 * Lo que `PATCH settings/` manda (la clave y su fecha son de sólo lectura). `show_rate_credit` sigue llegando
 * por compatibilidad pero ya no decide nada (el crédito lo decide el servidor en `today/`): no se manda.
 */
export type ConstructoraSettingsPatch = Partial<Omit<ConstructoraSettings, 'public_key' | 'public_key_rotated_at' | 'show_rate_credit'>>;

/** Lo que `PATCH projects/{id}/` cambia desde Configuración (exige `constructora.settings`). */
export type ProjectRulesPatch = Partial<
  Pick<Project, 'publish_price' | 'notify_buyer' | 'notify_channel' | 'commission_enabled' | 'commission_type' | 'commission_value' | 'commission_earned_on'>
>;

/**
 * Reglas de comportamiento del tenant que ven los roles con `constructora.sales.view`
 * (`settings/rules/`); sin la clave pública, los orígenes ni los destinatarios.
 */
export interface ConstructoraRules {
  accepted_currencies: Currency[];
  allocate_oldest_first: boolean;
  rate_side: RateSide;
  show_rate_credit: boolean;
  cancel_requires_totp: boolean;
  replan_requires_reason: boolean;
  commission_pay_requires_totp: boolean;
  hold_days: number;
  reminder_enabled: boolean;
  reminder_days: number;
}

export interface ManualRate {
  id: string;
  date: string;
  pair: string;
  buy: string;
  sell: string;
  set_by: number | null;
}

export interface RateBody {
  buy: string;
  sell: string;
  date?: string;
}

/** `rate` es null si no hay ninguna tasa vigente. */
export interface TodayRate {
  rate: {
    buy: string;
    sell: string;
    date: string;
    source: 'manual' | 'bcrd';
    is_fallback: boolean;
    /** Sólo con tasa de Divisa: crédito que debe mostrarse junto a la tasa. */
    credit?: { label: string; url: string };
    /** Sólo si el tenant fijó el lado (`buy`/`sell`) o exige la tasa manual (`manual`); con `auto` no viene. */
    side?: 'buy' | 'sell' | 'manual';
  } | null;
}

export interface PlanLine {
  kind: PlanItemKind | string;
  order: number;
  due_date: string;
  amount: string;
}

export interface PlanPreview {
  unit: string;
  currency: Currency;
  agreed_price: string;
  initial_pct: string;
  initial_amount: string;
  delivery_balance: string;
  lines: PlanLine[];
}

export interface PlanPreviewBody {
  unit: string;
  agreed_price?: string;
  initial_pct?: string;
  reservation?: string;
  signing?: string;
  extras?: { due_date: string; amount: string }[];
  installments?: number;
  reservation_date?: string;
  signing_date?: string;
  first_due?: string;
  delivery_date?: string | null;
  lines?: { kind: string; order: number; due_date: string; amount: string }[];
}

export interface SaleCreateBody extends PlanPreviewBody {
  customer: string;
  seller?: string;
  lead?: string | null;
  co_buyer?: string | null;
  /** Borrador que esta venta reemplaza: el servidor lo borra al crearla. */
  draft?: string | null;
}

export interface ReplanBody {
  tramos?: { count: number; amount?: string | null }[];
  lines?: { kind: 'separacion' | 'firma' | 'adicional' | 'cuota'; due_date: string; amount: string }[];
  reason?: string;
  confirm_warnings?: boolean;
}

export interface ReplanPreview {
  pending_total: string;
  warnings: string[];
  lines: PlanLine[];
}

export interface RegisterPaymentBody {
  amount: string;
  currency: Currency;
  date?: string;
  method: PaymentMethod;
  destination: PaymentDestination;
  bank_account?: string | null;
  reference?: string;
  rate?: string | null;
  item_ids?: string[];
}

export interface VoidPaymentBody {
  reason: string;
  authorizer_id: number;
  code: string;
}

/** Autorización TOTP de un dueño o administrador (`authorizer_id` + `code`). */
export interface TotpAuthorization {
  authorizer_id: number;
  code: string;
}

export interface CancelSaleResult {
  sale: SaleDetail;
  monto_cobrado: string;
}

export interface ReplanResult {
  revision: PlanRevision;
  sale: SaleDetail;
}

export interface PayCommissionBody {
  destination: PaymentDestination;
  bank_account?: string | null;
  reference?: string;
  date?: string | null;
  /** Con `commission_pay_requires_totp`: quién autoriza y su código de 6 dígitos. */
  authorizer_id?: number;
  code?: string;
}

/** Pago de varias comisiones `ganada` de una misma moneda (`commissions/pay-batch/`, 1 a 100 ids). */
export interface PayCommissionsBatchBody extends PayCommissionBody {
  ids: string[];
}

export interface PayCommissionsBatchResult {
  paid: number;
  /** Suma pagada, texto decimal. */
  total: string;
  currency: Currency;
  commissions: Commission[];
}

/** Cuenta de banco de caja (`/api/cashbox/bank-accounts/`). */
export interface BankAccount {
  id: string;
  bank_name: string;
  name: string;
  number_last4: string;
  currency: Currency;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface SalesListParams {
  status?: SaleStatus;
  unit?: string;
  unit__building__project?: string;
  customer?: string;
  seller?: string;
  seller_kind?: SellerKind;
  /** `expired`: separadas con el bloqueo vencido; `active`: las vigentes. */
  hold?: 'expired' | 'active';
  search?: string;
  ordering?: string;
  page?: number;
  page_size?: number;
}

export interface LeadsListParams {
  status?: LeadStatus;
  project?: string;
  assigned_to?: number;
  search?: string;
  page?: number;
  page_size?: number;
}

export interface CommissionsParams {
  status?: CommissionStatus;
  seller?: string;
  seller_kind?: SellerKind;
  project?: string;
  from?: string;
  to?: string;
  page?: number;
  page_size?: number;
}

export interface InventoryParams {
  project?: string;
  building?: string;
  building__project?: string;
  unit_type?: string;
  status?: UnitStatus;
  floor?: number;
  page?: number;
  page_size?: number;
}
