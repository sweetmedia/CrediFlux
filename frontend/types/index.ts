import type { Montos } from '@/lib/utils/montos';
// Billing Types (re-export)
export * from './billing';

// User Types
export interface User {
  id: number;  // PK entero de users.User
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  full_name: string;
  phone: string | null;
  avatar: string | null;
  bio: string | null;
  job_title: string | null;
  department: string | null;
  role: 'admin' | 'manager' | 'loan_officer' | 'collector' | 'collection_supervisor' | 'accountant' | 'cashier' | 'viewer';
  collection_zone?: string;
  daily_collection_target?: number;
  tenant?: number;
  tenant_name?: string;
  is_tenant_owner: boolean;
  /** Códigos de permiso del usuario actual (ausente en sesiones cacheadas antes de D6). */
  permissions?: string[];
  is_staff: boolean;
  is_superuser: boolean;
  is_active: boolean;
  email_verified: boolean;
  receive_notifications: boolean;
  is_2fa_enabled: boolean;
  created_at: string;
  updated_at?: string;
  last_login_at: string | null;
}

// Two-Factor Authentication Types
export interface TwoFactorSetupResponse {
  secret: string;
  qr_code: string;
  provisioning_uri: string;
}

export interface TwoFactorVerifyResponse {
  message: string;
  backup_codes: string[];
}

export interface TwoFactorLoginRequired {
  requires_2fa: true;
  temp_token: string;
  message: string;
}

export interface TwoFactorBackupCodesStatus {
  is_2fa_enabled: boolean;
  backup_codes_remaining: number;
}

// Customer Types
// Mismas opciones que Customer.id_type en el backend
export const ID_TYPES = ['cedula', 'rnc', 'nss', 'ncf', 'passport', 'driver_license'] as const;
export type IdType = (typeof ID_TYPES)[number];
export const EMPLOYMENT_STATUSES = ['employed', 'self_employed', 'unemployed', 'retired'] as const;
export type EmploymentStatus = (typeof EMPLOYMENT_STATUSES)[number];

export type MaritalStatus = 'S' | 'C' | 'U' | 'D' | 'V';
export type HousingType = 'propia' | 'alquilada' | 'familiar';

export interface Customer {
  id: string;
  customer_id: string;
  first_name: string;
  middle_name?: string;
  last_name: string;
  full_name: string;
  date_of_birth: string;
  gender?: 'M' | 'F' | 'O';
  email: string;
  phone: string;
  alternate_phone?: string;
  nickname?: string;
  supervisor_name?: string;
  supervisor_phone?: string;
  marital_status?: MaritalStatus | '';
  sector?: string;
  municipality?: string;
  birth_place?: string;
  housing_type?: HousingType | '';
  address_line1: string;
  address_line2?: string;
  city: string;
  state: string;
  country: string;
  postal_code: string;
  id_type: IdType;
  id_number: string;
  id_expiry_date?: string;
  id_document?: string;
  employment_status?: EmploymentStatus;
  employer_name?: string;
  occupation?: string;
  employment_start_date?: string;
  monthly_income?: number;
  /** Moneda del ingreso (código ISO; DOP si no viene). */
  monthly_income_currency?: string;
  credit_score?: number;
  status: 'active' | 'inactive' | 'blacklisted';
  notes?: string;
  photo?: string;
  total_loans: number;
  active_loans: number;
  documents?: CustomerDocumentListItem[];
  created_at: string;
  updated_at: string;
}

// Customer Document Types
export type CustomerDocumentType =
  | 'id_card'
  | 'passport'
  | 'drivers_license'
  | 'proof_of_income'
  | 'bank_statement'
  | 'proof_of_address'
  | 'employment_letter'
  | 'tax_return'
  | 'business_license'
  | 'utility_bill'
  | 'contract'
  | 'other';

export type CustomerDocumentVerificationStatus =
  | 'pending'
  | 'verified'
  | 'rejected'
  | 'expired';

export interface CustomerDocumentListItem {
  id: string;
  document_type: CustomerDocumentType;
  document_type_display: string;
  title: string;
  verification_status: CustomerDocumentVerificationStatus;
  verification_status_display: string;
  is_expired: boolean;
  expiry_date?: string;
  is_primary: boolean;
  created_at: string;
}

export interface CustomerDocument {
  id: string;
  customer: string;
  document_type: CustomerDocumentType;
  document_type_display: string;
  title: string;
  description?: string;
  document_file: string;
  file_size: number;
  file_type: string;
  file_size_mb: number;
  verification_status: CustomerDocumentVerificationStatus;
  verification_status_display: string;
  verified_by?: string;
  verified_by_name?: string;
  verified_at?: string;
  rejection_reason?: string;
  issue_date?: string;
  expiry_date?: string;
  is_expired: boolean;
  notes?: string;
  is_primary: boolean;
  created_at: string;
  updated_at: string;
}

export interface CustomerDocumentCreate {
  customer: string;
  document_type: CustomerDocumentType;
  title: string;
  description?: string;
  document_file: File;
  issue_date?: string;
  expiry_date?: string;
  notes?: string;
  is_primary?: boolean;
}

// Loan Types
export interface Loan {
  id: string;
  loan_number: string;
  customer: string;
  customer_name: string;
  customer_details: {
    id: string;
    customer_id: string;
    full_name: string;
    email: string;
    phone: string;
    status: string;
    created_at: string;
  };
  loan_type: 'personal' | 'auto' | 'mortgage' | 'business' | 'student' | 'payday';
  principal_amount: number;
  /** Moneda del préstamo (código ISO). */
  currency: string;
  interest_rate: number;
  interest_type: 'fixed' | 'variable' | 'variable_rd' | 'flat' | 'saldo_insoluto' | 'french' | 'german';
  term_months: number;
  payment_frequency: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'quarterly';
  payment_amount: number;
  application_date: string;
  approval_date?: string;
  rejection_date?: string;
  disbursement_date?: string;
  first_payment_date?: string;
  maturity_date?: string;
  status: 'pending' | 'approved' | 'active' | 'paid' | 'defaulted' | 'written_off' | 'rejected';
  outstanding_balance: number;
  total_paid: number;
  total_interest_paid: number;
  late_fees: number;
  loan_officer?: string;
  loan_officer_name?: string;
  approved_by?: string;
  approved_by_name?: string;
  rejected_by?: string;
  rejected_by_name?: string;
  approval_notes?: string;
  purpose?: string;
  notes?: string;
  terms_accepted: boolean;
  contract_document?: string;
  contract_id?: string | null;
  contract_status?: 'draft' | 'pending_signature' | 'signed' | 'active' | 'completed' | 'cancelled' | null;
  contract_is_signed?: boolean;
  total_amount: number;
  is_overdue: boolean;
  collaterals: Collateral[];
  payment_schedules: LoanSchedule[];
  recent_payments: LoanPayment[];
  created_at: string;
  updated_at: string;
}

// Loan Schedule Types
export interface LoanSchedule {
  id: string;
  loan: string;
  loan_number: string;
  customer_name: string;
  customer_phone?: string;
  installment_number: number;
  due_date: string;
  /** Código ISO de la moneda del objeto (USD, DOP…). */
  currency: string;
  total_amount: number;
  principal_amount: number;
  interest_amount: number;
  paid_amount: number;
  paid_date?: string;
  actual_payment_date?: string;
  days_overdue: number;
  late_fee_amount: number;
  late_fee_paid: number;
  /** Mora condonada (vigente) de la cuota. Pendiente = amount − paid − waived. */
  late_fee_waived?: number | string;
  status: 'pending' | 'paid' | 'overdue' | 'partial' | 'written_off';
  balance: number;
  created_at: string;
  updated_at: string;
}

/** Condonación de mora (GET /api/loans/{id}/late-fee-waivers/). Montos en texto, RD$. */
export interface LateFeeWaiver {
  id: string;
  loan: string;
  schedule: string;
  installment_number: number;
  amount: string;
  /** Código ISO de la moneda del objeto (USD, DOP…). */
  currency: string;
  reason: string;
  authorized_by: { id: number; name: string } | null;
  created_by: { id: number; name: string } | null;
  created_at: string;
  voided_at: string | null;
  voided_by: { id: number; name: string } | null;
  void_reason: string;
}

// Loan Payment Types
/** Comprobante fiscal de un cobro (`comprobante_fiscal` del detalle del pago). */
export interface ComprobanteFiscalCobro {
  id: string;
  ecf_type: string;
  encf_number: string | null;
  status: string;
  status_display: string;
  security_code: string;
  total: string;
  url_consulta: string | null;
  nota_credito: { id: string; encf_number: string | null; status: string } | null;
}

export interface LoanPayment {
  id: string;
  payment_number: string;
  loan: string;
  loan_number: string;
  customer_name: string;
  schedule?: string;
  payment_date: string;
  /** Código ISO de la moneda del objeto (USD, DOP…). */
  currency: string;
  amount: number;
  principal_paid: number;
  interest_paid: number;
  late_fee_paid: number;
  payment_method: 'cash' | 'check' | 'bank_transfer' | 'card' | 'mobile_payment';
  reference_number?: string;
  status: 'pending' | 'completed' | 'failed' | 'reversed' | 'cancelled';
  notes?: string;
  receipt?: string;
  /** Cliente del préstamo (uuid) y su cédula. */
  customer_id?: string | null;
  customer_id_number?: string | null;
  /** Quien registró el pago (nombre completo o correo); null sin creador. */
  created_by_name?: string | null;
  /** «cuota 3», «cuotas 3–4», «abono a capital», «cuota 6 + abono»; null sin cuotas. */
  cuotas_label?: string | null;
  loan_status?: string;
  loan_principal_amount?: number;
  loan_outstanding_balance?: number;
  loan_total_paid?: number;
  reversed_at?: string | null;
  reversed_by?: number | null;
  reversal_reason?: string | null;
  /** Sólo en el detalle (GET /api/loans/payments/{id}/). */
  allocations?: PaymentAllocation[];
  efecto?: PaymentEffect;
  /** Sólo en el detalle: veces que el cliente imprimió el recibo y la última (las de soporte no cuentan). */
  impresiones?: { count: number; ultima: { por: string; en: string } | null };
  /** Sólo en el detalle: interés + mora cobrados (lo que un comprobante puede facturar). */
  facturable?: string;
  /** Sólo en el detalle: el e-CF del cobro (propio o una factura hecha a mano), o null si no tiene. */
  comprobante_fiscal?: ComprobanteFiscalCobro | null;
  created_at: string;
  updated_at: string;
}

/** Línea del reparto de un pago a una cuota (detalle del pago). Montos como string con 2 decimales. */
export interface PaymentAllocation {
  schedule: string | null;
  numero: number | null;
  vence: string | null;
  kind: 'cuota' | 'abono' | string;
  late_fee_paid: string;
  interest_paid: string;
  principal_paid: string;
  interest_waived: string;
  /** Moneda del pago (la del préstamo). */
  currency: string;
  completa: boolean;
  falta: string;
}

/** Cómo quedó el préstamo justo después de este pago (detalle del pago). */
export interface PaymentEffect {
  balance_antes: string;
  balance_despues: string;
  vencido_pendiente: string;
  pagadas: number;
  parcial: number | null;
}

// Collateral Types
export type CollateralType = 'vehicle' | 'property' | 'equipment' | 'inventory' | 'securities' | 'cash_deposit' | 'other';

// Type-specific metadata interfaces
export interface VehicleMetadata {
  brand?: string;
  model?: string;
  year?: number;
  plate?: string;
  color?: string;
  vin?: string;
  engine_number?: string;
}

export interface PropertyMetadata {
  address?: string;
  size_sqm?: number;
  title_deed_number?: string;
  registry_number?: string;
}

export interface EquipmentMetadata {
  brand?: string;
  model?: string;
  serial_number?: string;
}

export type CollateralMetadata = VehicleMetadata | PropertyMetadata | EquipmentMetadata | Record<string, any>;

export interface Collateral {
  id: string;
  loan: string;
  collateral_type: CollateralType;
  description: string;
  /** Código ISO de la moneda del objeto (USD, DOP…). */
  currency: string;
  estimated_value: number;
  appraisal_value?: number;
  appraisal_date?: string;
  documents?: string;
  photos?: string;
  status: 'active' | 'released' | 'liquidated';
  notes?: string;
  metadata?: CollateralMetadata;
  created_at: string;
  updated_at: string;
}

export interface CollateralCreate {
  collateral_type: CollateralType;
  description: string;
  estimated_value: number;
  appraisal_value?: number;
  appraisal_date?: string;
  documents?: File;
  photos?: File;
  notes?: string;
  metadata?: CollateralMetadata;
}

// Tenant Types
export interface Tenant {
  id: number;
  name: string;
  business_name: string;
  subscription_plan: 'basic' | 'professional' | 'enterprise';
  is_active: boolean;
  // El login de tenant trae `domain`; /api/tenants/settings/ trae logo/colores.
  domain?: string;
  /** URL firmada del logo (expira; ver Task 17). */
  logo?: string | null;
  primary_color?: string;
  /** 2FA obligatoria para dueño y administradores (sólo lectura; la cambia la plataforma). */
  require_2fa?: boolean;
}

// Auth Types
export interface LoginCredentials {
  email: string;
  password: string;
}

export interface TenantLoginResponse {
  access_token: string;
  refresh_token: string;
  user: User;
  tenant: Tenant;
  message: string;
}

export interface AuthResponse {
  access: string;
  refresh: string;
  user: User;
}

// Tenant Registration
export interface TenantRegistrationData {
  business_name: string;
  tenant_name: string;
  tax_id?: string;
  email: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  country?: string;
  postal_code?: string;
  subdomain: string;
  owner_first_name: string;
  owner_last_name: string;
  owner_email: string;
  owner_password: string;
  owner_phone?: string;
  subscription_plan: 'basic' | 'professional' | 'enterprise';
}

// Email Verification
export interface EmailVerificationRequest {
  email: string;
}

export interface EmailVerificationConfirm {
  uid: string;
  token: string;
}

// Password Reset
export interface PasswordResetRequest {
  email: string;
}

export interface PasswordResetConfirm {
  uid: string;
  token: string;
  new_password: string;
  confirm_password: string;
}

// Profile Update
export interface ProfileUpdateData {
  first_name?: string;
  last_name?: string;
  phone?: string;
  avatar?: File | null;
  bio?: string;
  job_title?: string;
  department?: string;
  receive_notifications?: boolean;
}

// Password Change
export interface PasswordChangeData {
  current_password: string;
  new_password: string;
  confirm_password: string;
}

// Team Member Types
export interface TeamMember {
  id: number;
  email: string;
  username: string;
  first_name: string;
  last_name: string;
  full_name: string;
  phone: string;
  role: 'admin' | 'manager' | 'loan_officer' | 'accountant' | 'cashier' | 'viewer';
  job_title: string | null;
  department: string | null;
  is_tenant_owner: boolean;
  is_active: boolean;
  email_verified: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface TeamMemberCreate {
  email: string;
  username: string;
  first_name: string;
  last_name: string;
  phone?: string;
  password: string;
  role: 'admin' | 'manager' | 'loan_officer' | 'accountant' | 'cashier' | 'viewer';
  job_title?: string;
  department?: string;
}

export interface TeamMemberUpdate {
  first_name?: string;
  last_name?: string;
  phone?: string;
  role?: 'admin' | 'manager' | 'loan_officer' | 'accountant' | 'cashier' | 'viewer';
  job_title?: string;
  department?: string;
  is_active?: boolean;
}

// API Response Types
export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface ApiError {
  detail?: string;
  [key: string]: any;
}

// Statistics Types
export interface LoanStatistics {
  total_loans: number;
  active_loans: number;
  pending_loans: number;
  paid_loans: number;
  defaulted_loans: number;
  overdue_loans: number;
  total_disbursed: Montos;
  total_outstanding: Montos;
  total_collected: Montos;
}

export interface CustomerStatistics {
  total_loans: number;
  active_loans: number;
  paid_loans: number;
  defaulted_loans: number;
  total_borrowed: Montos;
  total_outstanding: Montos;
}

// Collection Types
export type CollectionReminderType =
  | 'upcoming_3'
  | 'upcoming_1'
  | 'due_today'
  | 'overdue_1'
  | 'overdue_3'
  | 'overdue_7'
  | 'overdue_15'
  | 'overdue_30';

export type CollectionChannel = 'email' | 'sms' | 'whatsapp' | 'call';

export type CollectionReminderStatus = 'pending' | 'sent' | 'failed' | 'cancelled';

export interface CollectionReminder {
  id: string;
  loan_schedule: string;
  loan: string;
  loan_number: string;
  customer: string;
  customer_name: string;
  reminder_type: CollectionReminderType;
  reminder_type_display: string;
  channel: CollectionChannel;
  channel_display: string;
  scheduled_for: string;
  sent_at?: string;
  status: CollectionReminderStatus;
  status_display: string;
  message_content: string;
  sent_by?: string;
  sent_by_name?: string;
  error_message?: string;
  customer_response?: string;
  response_received_at?: string;
  created_at: string;
  updated_at: string;
}

export interface CollectionReminderCreate {
  loan_schedule: string;
  loan: string;
  customer: string;
  reminder_type: CollectionReminderType;
  channel: CollectionChannel;
  scheduled_for: string;
  message_content: string;
}

export type CollectionContactType =
  | 'phone_call'
  | 'sms'
  | 'whatsapp'
  | 'email'
  | 'home_visit'
  | 'office_visit'
  | 'meeting';

export type CollectionContactOutcome =
  | 'answered'
  | 'no_answer'
  | 'wrong_number'
  | 'promise_to_pay'
  | 'payment_plan'
  | 'partial_payment'
  | 'full_payment'
  | 'dispute'
  | 'hardship'
  | 'refused_to_pay'
  | 'not_reachable';

export interface CollectionContact {
  id: string;
  loan: string;
  loan_number: string;
  customer: string;
  customer_name: string;
  contact_date: string;
  contact_type: CollectionContactType;
  contact_type_display: string;
  contacted_by?: string;
  contacted_by_name?: string;
  outcome: CollectionContactOutcome;
  outcome_display: string;
  /** Código ISO de la moneda del objeto (USD, DOP…). */
  currency: string;
  promise_date?: string;
  promise_amount?: number;
  promise_kept?: boolean;
  notes: string;
  next_contact_date?: string;
  requires_escalation: boolean;
  created_at: string;
  updated_at: string;
}

export interface CollectionContactCreate {
  loan: string;
  customer: string;
  contact_date: string;
  contact_type: CollectionContactType;
  outcome: CollectionContactOutcome;
  promise_date?: string;
  promise_amount?: number;
  promise_kept?: boolean;
  notes: string;
  next_contact_date?: string;
  requires_escalation?: boolean;
}

// Task Types (Kanban Board)
export type TaskStatus = 'todo' | 'in_progress' | 'review' | 'done';
export type TaskPriority = 'low' | 'medium' | 'high';

export interface TaskCustomerInfo {
  id: string;
  customer_id: string;
  full_name: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  alternate_phone: string | null;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  status_display: string;
  priority: TaskPriority;
  priority_display: string;
  assignee: string | null;
  assignee_name: string | null;
  customer: string | null;
  customer_name: string | null;
  customer_info: TaskCustomerInfo | null;
  due_date: string | null;
  tags: string[];
  position: number;
  is_overdue: boolean;
  created_by: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface TaskCreate {
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  assignee?: string;
  customer?: string;
  due_date?: string;
  tags?: string[];
  position?: number;
}

export interface TaskUpdate extends Partial<TaskCreate> {}

export interface TaskMove {
  status: TaskStatus;
  position?: number;
}

export interface TasksByStatus {
  todo: Task[];
  in_progress: Task[];
  review: Task[];
  done: Task[];
}

export interface TaskStatistics {
  total: number;
  by_status: {
    todo: number;
    in_progress: number;
    review: number;
    done: number;
  };
  by_priority: {
    low: number;
    medium: number;
    high: number;
  };
  overdue: number;
}

// ===== Dashboard de Gerencia y de Cobranza (GET /api/loans/dashboard/{manager,collections}/) =====
// Dinero: string con 2 decimales («12345.00»); porcentajes: string con 1 decimal («52.1») o null
// sin base; fechas ISO; horas «HH:MM:SS»; ids de préstamo como string. Un bloque sin permiso no viene.

/** Monto como string con 2 decimales («12345.00»). */
export type DashboardMoney = string;
/** Porcentaje con 1 decimal («52.1»); null cuando no hay base. */
export type DashboardPct = string | null;

export type ManagerPeriod = 'today' | 'month' | 'quarter';
export type CollectionsPeriod = 'today' | 'week' | 'month';

export interface DashboardPeriodo<P extends string = string> {
  clave: P;
  inicio: string;
  fin: string;
}

export interface DashboardEficiencia {
  exigible: DashboardMoney;
  cobrado: DashboardMoney;
  pct: DashboardPct;
}

export interface DashboardCuotaHoy {
  loan_id: string;
  numero: string;
  cliente: string;
  monto: DashboardMoney;
  /** Moneda del préstamo (código ISO). */
  moneda?: string;
  /** Hora en que se cobró («HH:MM:SS») o null si sigue pendiente. */
  cobrada_a: string | null;
}

export interface DashboardCuotasHoy {
  total: DashboardMoney;
  cobrado: DashboardMoney;
  cuotas: number;
  cobradas: number;
  filas: DashboardCuotaHoy[];
}

export type DashboardTramo = 'al_dia' | '1_30' | '31_60' | '61_90' | '90_mas';

export interface DashboardAntiguedad {
  tramo: DashboardTramo;
  prestamos: number;
  saldo: DashboardMoney;
  pct: DashboardPct;
}

export interface DashboardPar {
  pct: DashboardPct;
  saldo: DashboardMoney;
  prestamos: number;
  clientes: number;
}

export interface DashboardPorTipo {
  tipo: string;
  etiqueta: string;
  prestamos: number;
  saldo: DashboardMoney;
}

export interface DashboardProgramadoMes {
  /** «YYYY-MM». */
  mes: string;
  programado: DashboardMoney;
  cobrado: DashboardMoney;
  pct: DashboardPct;
  /** El mes en curso. */
  parcial: boolean;
}

export interface DashboardSolicitud {
  loan_id: string;
  numero: string;
  /** Etiqueta del tipo de préstamo. */
  tipo: string;
  cliente: string;
  oficial: string | null;
  monto: DashboardMoney;
  /** Moneda del préstamo (código ISO). */
  moneda: string;
  /** Días desde que se creó. */
  espera: number;
}

export interface DashboardPeorMora {
  loan_id: string;
  numero: string;
  cliente: string;
  dias_atraso: number;
  vencido: DashboardMoney;
  /** Moneda del préstamo (código ISO). */
  moneda?: string;
}

export interface ManagerDashboard {
  periodo: DashboardPeriodo<ManagerPeriod>;
  generado: string;
  /** Moneda de los gráficos y tablas (`?moneda=`; por defecto, la de la financiera). */
  moneda: string;
  /** Monedas con préstamos (la por defecto siempre va), para el selector. */
  monedas: string[];
  // loans.view
  /** Cartera bruta por moneda; los demás bloques de loans.view son de `moneda`. */
  cartera?: { bruta: Montos; prestamos: number; clientes: number };
  antiguedad?: DashboardAntiguedad[];
  par?: Record<'30' | '60' | '90', DashboardPar>;
  clientes?: { activos: number; nuevos_mes: number };
  por_tipo?: DashboardPorTipo[];
  // loans.view + payments.view
  eficiencia?: DashboardEficiencia;
  programado_vs_cobrado?: DashboardProgramadoMes[];
  recaudado_vs_desembolsado?: {
    recaudado: DashboardMoney;
    desembolsado: DashboardMoney;
    prestamos_nuevos: number;
    neto: DashboardMoney;
  };
  cuotas_hoy?: DashboardCuotasHoy;
  // loans.approve
  solicitudes?: {
    cantidad: number;
    monto: Montos;
    mas_antigua_dias: number | null;
    /** ≤5, la más antigua primero. */
    filas: DashboardSolicitud[];
  };
  // collections.view
  /** Más de 30 días de atraso y 7 o más sin gestión; `peor` = el de más días de atraso. */
  mora_sin_gestion?: { cantidad: number; de_clientes: number; peor: DashboardPeorMora | null };
  promesas?: { hoy: number; rotas_ayer: number };
}

export interface DashboardAlertaFila {
  /** Moneda del préstamo (código ISO). */
  moneda?: string;
  loan_id: string;
  numero: string;
  cliente: string;
  vencido: DashboardMoney;
}

export interface DashboardSinGestionFila extends DashboardAlertaFila {
  dias_atraso: number;
}

export interface DashboardEscaladoFila extends DashboardAlertaFila {
  contacto_id: string;
  fecha: string;
  dias_atraso: number;
  visita_fallida: { fecha: string; resultado: string } | null;
}

export interface DashboardAlerta<F> {
  cantidad: number;
  /** Σ del vencido de todas (no sólo de las filas), por moneda. */
  vencido: Montos;
  /** ≤5. */
  filas: F[];
}

export type DashboardAccion = 'llamar' | 'whatsapp' | 'visitar' | 'reprogramar' | 'registrar_pago';

export interface DashboardColaFila {
  prioridad: number;
  loan_id: string;
  numero: string;
  cliente: string;
  /** Moneda del préstamo (código ISO). */
  moneda?: string;
  motivo: string;
  detalle: string;
  vencido: DashboardMoney;
  accion: DashboardAccion;
  telefono: string | null;
}

export interface CollectionsDashboard {
  periodo: DashboardPeriodo<CollectionsPeriod>;
  generado: string;
  /** Moneda de la mora por tramo, la eficiencia y las cuotas de hoy (`?moneda=`; por defecto, la de la financiera). */
  moneda: string;
  /** Monedas con préstamos (la por defecto siempre va), para el selector. */
  monedas: string[];
  /** `monto` por moneda; los conteos son totales. */
  vencido: { monto: Montos; cuotas: number; prestamos: number; prestamos_30: number };
  /** Sólo con `payments.view`. */
  eficiencia?: DashboardEficiencia;
  /** Sin cartera por cobrador es la misma cifra que `eficiencia` («vs la financiera»). Sólo con `payments.view`. */
  eficiencia_financiera?: DashboardEficiencia;
  /** Últimos 30 días hasta ayer. */
  promesas_cumplidas: { cumplidas: number; vencidas: number; pct: DashboardPct; rotas_ayer: number };
  prestamos_en_gestion: { prestamos: number; clientes: number };
  alertas: {
    sin_gestion: DashboardAlerta<DashboardSinGestionFila>;
    escalados: DashboardAlerta<DashboardEscaladoFila>;
    promesas_hoy: DashboardAlerta<DashboardAlertaFila>;
    rotas_ayer: DashboardAlerta<DashboardAlertaFila>;
  };
  /** `total` y `en_juego` (Σ vencido) cuentan toda la cola; `filas`, las primeras 20. */
  cola: { total: number; en_juego: Montos; filas: DashboardColaFila[] };
  /** Sólo con `payments.view`. */
  cuotas_hoy?: DashboardCuotasHoy;
  mora_por_tramo: { tramo: Exclude<DashboardTramo, 'al_dia'>; cuotas: number; monto: DashboardMoney; pct: DashboardPct }[];
  gestiones_semana: {
    /** Lunes a viernes. */
    dias: { dia: string; gestiones: number; contactados: number }[];
    gestiones: number;
    contactados: number;
    tasa_contacto: DashboardPct;
  };
  promesas_por_semana: {
    /** 4 semanas, la más antigua primero. */
    semanas: { desde: string; hasta: string; vencidas: number; cumplidas: number }[];
    vencidas: number;
    cumplidas: number;
    cumplimiento: DashboardPct;
  };
}
