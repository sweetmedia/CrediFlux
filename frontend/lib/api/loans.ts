import { apiClient } from './client';
import type { Montos } from '@/lib/utils/montos';
import { descargarPdf } from './download';
import {
  Loan,
  LoanPayment,
  LoanSchedule,
  LateFeeWaiver,
  Collateral,
  PaginatedResponse,
  LoanStatistics,
  CollectionReminder,
  CollectionReminderCreate,
  CollectionContact,
  CollectionContactCreate,
  ManagerDashboard,
  ManagerPeriod,
  CollectionsDashboard,
  CollectionsPeriod,
} from '@/types';

/** Fila de GET /api/loans/ (LoanListSerializer). */
export interface LoanListItem {
  id: string;
  loan_number: string;
  customer: string;
  customer_name: string;
  customer_id_number?: string | null;
  customer_id_type?: string | null;
  loan_type: string;
  principal_amount: number;
  /** Moneda del préstamo (código ISO). */
  currency: string;
  interest_rate: number | string;
  interest_type: string;
  term_months: number;
  payment_frequency: string;
  payment_amount: number;
  outstanding_balance: number;
  total_paid: number;
  status: string;
  disbursement_date?: string | null;
  first_payment_date?: string | null;
  maturity_date?: string | null;
  next_payment_date?: string | null;
  is_overdue: boolean;
  /** Días desde la cuota vencida sin saldar más antigua; 0 si no está en mora. */
  days_overdue: number;
  late_fees: number;
  contract_id?: string | null;
  contract_status?: string | null;
  contract_is_signed?: boolean;
  total_installments: number;
  paid_installments: number;
  loan_officer_name?: string | null;
  collector?: number | null;
  collector_name?: string | null;
  /** Regla única de mora del backend (services/arrears.py). */
  in_arrears?: boolean;
  created_at: string;
}

/** GET /api/loans/stats/: KPI y conteos de la lista, calculados en la BD. */
export interface LoanStats {
  total_count: number;
  active_count: number;
  active_balance: Montos;
  pending_count: number;
  pending_amount: Montos;
  pending_oldest_date: string | null;
  approved_count: number;
  paid_count: number;
  rejected_count: number;
  overdue_count: number;
  overdue_30_count: number;
  overdue_30_amount: Montos;
  disbursed_month_count: number;
  disbursed_month_amount: Montos;
  officers: { id: number; name: string; count: number }[];
}

export interface LoanListParams {
  page?: number;
  page_size?: number;
  search?: string;
  status?: string;
  loan_type?: string;
  customer?: string;
  loan_officer?: string;
  /** id del cobrador o `none` (sin cobrador). */
  collector?: string;
  in_arrears?: boolean;
  ordering?: string;
}

/** Garante de un préstamo (GET /api/loans/guarantors/?loan=). */
export interface LoanGuarantor {
  id: string;
  loan: string;
  full_name: string;
  id_type: string;
  id_number: string;
  phone: string;
  relationship: string;
  relationship_display: string;
  status: string;
  status_display: string;
  created_at: string;
}

function query(params?: object): string {
  const q = new URLSearchParams();
  Object.entries(params ?? {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '' && value !== false) q.append(key, String(value));
  });
  return q.toString();
}

export interface Collector {
  id: number;
  nombre: string;
  prestamos_asignados: number;
}

export type OverdueTramo = '1-30' | '31-60' | '61-90' | '90+';

export interface OverdueParams {
  tramo?: OverdueTramo | '';
  con_promesa?: boolean;
  sin_gestion?: boolean;
  /** id del cobrador o `none`. */
  collector?: string;
  search?: string;
  /** dias | vencido | mora | ultima_gestion | cliente | numero, con `-` para invertir. */
  ordering?: string;
  page?: number;
}

export interface OverdueRow {
  id: string;
  numero: string;
  cliente: string;
  customer_id: string;
  telefono: string | null;
  collector: number | null;
  collector_name: string | null;
  /** null sin cobrador; false si el asignado ya no puede cobrar (desactivado o sin permiso de cobrador). */
  collector_elegible: boolean | null;
  /** Moneda del préstamo: `vencido`, `mora` y el monto de la promesa vienen en ella. */
  moneda: string;
  vencido: string;
  cuotas_vencidas: number;
  mora: string;
  dias: number;
  /** `tipo` es el valor crudo del modelo (p. ej. `phone_call`); `tipo_label`/`resultado_label` ya vienen en español. */
  ultima_gestion: { fecha: string; tipo: string; tipo_label: string; resultado_label: string } | null;
  /** Sólo promesas con fecha de hoy en adelante y sin marcar; `monto` puede ser "0.00". */
  promesa: { fecha: string; monto: string } | null;
}

/** Totales por moneda (`{DOP: '1200.00', USD: '15.00'}`); `pct_cartera` es el % de la cartera de cada moneda. */
export interface OverdueSummary {
  saldo_en_riesgo: Montos;
  pct_cartera: Record<string, number>;
  vencido: Montos;
  cuotas_vencidas: number;
  mora: Montos;
  dias_promedio: number;
  promesas: { monto: Montos; prestamos: number; hoy: number };
}

/** Pestañas del tablero (toda la mora, no el filtro actual). */
export interface OverdueCounts {
  todos: number;
  '1-30': number;
  '31-60': number;
  '61-90': number;
  '90+': number;
  con_promesa: number;
  sin_gestion: number;
  sin_cobrador: number;
}

export type OverdueBoard = PaginatedResponse<OverdueRow> & {
  resumen: OverdueSummary;
  conteos: OverdueCounts;
};

export type FormatoRecibo = 'carta' | 'ticket';
export type FormatoBalance = 'carta' | 'ticket';

export const guarantorsAPI = {
  async list(loan: string): Promise<LoanGuarantor[]> {
    const r = await apiClient.get<PaginatedResponse<LoanGuarantor> | LoanGuarantor[]>(`/api/loans/guarantors/?${query({ loan, page_size: 50 })}`);
    return Array.isArray(r) ? r : r.results ?? [];
  },
};

/** Cuerpo de POST /api/loans/calculate/ y /calculate/pdf/ (LoanCalculatorInputSerializer). */
export interface SimulationBody {
  principal_amount: string;
  interest_rate: string;
  term: number;
  payment_frequency: string;
  amortization_method: string;
  legal_fees?: string;
  legal_fees_condition?: string;
  start_date: string;
  /** Moneda de la simulación; sin ella, la por defecto de la financiera. */
  currency?: string;
}

/** Topes de la política tal como se escriben (vacío = sin tope); GET /api/loans/policy-impact/. */
export interface PolicyImpactParams {
  currency?: string;
  min_interest_rate?: string;
  max_interest_rate?: string;
  min_loan_amount?: string;
  max_loan_amount?: string;
  min_loan_term_months?: string;
  max_loan_term_months?: string;
}

/** Préstamos vivos fuera de los topes pedidos. */
export interface PolicyImpact {
  tasa: number;
  monto: number;
  plazo: number;
}

export const loansAPI = {
  /** Cuántos préstamos vivos quedan fuera de los topes pedidos (por tasa, monto y plazo). */
  async policyImpact(params: PolicyImpactParams): Promise<PolicyImpact> {
    return apiClient.get<PolicyImpact>(`/api/loans/policy-impact/?${query(params)}`);
  },

  // Loan Calculator
  async calculateLoan(data: SimulationBody): Promise<any> {
    return apiClient.post<any>('/api/loans/calculate/', data);
  },

  /** Descarga la «Simulación de préstamo» en PDF (mismo cálculo que /calculate/). */
  async downloadSimulationPdf(data: SimulationBody, filename: string): Promise<void> {
    const blob = await apiClient.post<Blob>('/api/loans/calculate/pdf/', data, { responseType: 'blob' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  },

  // Get all loans. Las filas son de LoanListSerializer (`LoanListItem`); el tipo por
  // defecto `Loan` se conserva por las pantallas que aún lo usan.
  async getLoans<T = Loan>(params?: LoanListParams): Promise<PaginatedResponse<T>> {
    return apiClient.get<PaginatedResponse<T>>(`/api/loans/?${query(params)}`);
  },

  /** Tablero de mora por préstamo (collections.view). */
  async getOverdueBoard(params?: OverdueParams): Promise<OverdueBoard> {
    // El backend sólo lee `con_promesa=1` / `sin_gestion=1`.
    const { con_promesa, sin_gestion, ...resto } = params ?? {};
    const q = query({ ...resto, con_promesa: con_promesa ? 1 : undefined, sin_gestion: sin_gestion ? 1 : undefined });
    return apiClient.get<OverdueBoard>(`/api/loans/overdue-board/?${q}`);
  },

  /** Usuarios elegibles como cobrador, con su cartera asignada (collections.view). */
  async getCollectors(): Promise<Collector[]> {
    return apiClient.get<Collector[]>('/api/loans/collectors/');
  },

  /** Asigna (o quita con null) el cobrador de varios préstamos; todo o nada (collections.supervise). */
  async assignCollector(loanIds: string[], collectorId: number | null): Promise<{ actualizados: number }> {
    return apiClient.post<{ actualizados: number }>('/api/loans/assign-collector/', {
      loan_ids: loanIds,
      collector_id: collectorId,
    });
  },

  /** KPI y conteos de la lista (respeta búsqueda, tipo, oficial y mora). */
  async getStats(params?: Pick<LoanListParams, 'search' | 'loan_type' | 'loan_officer'>): Promise<LoanStats> {
    return apiClient.get<LoanStats>(`/api/loans/stats/?${query(params)}`);
  },

  // Get loan by ID
  async getLoan(id: string): Promise<Loan> {
    return apiClient.get<Loan>(`/api/loans/${id}/`);
  },

  // Create loan
  async createLoan(data: Partial<Loan>): Promise<Loan> {
    return apiClient.post<Loan>('/api/loans/', data);
  },

  // Update loan
  async updateLoan(id: string, data: Partial<Loan>): Promise<Loan> {
    return apiClient.put<Loan>(`/api/loans/${id}/`, data);
  },

  // Delete loan
  async deleteLoan(id: string): Promise<void> {
    return apiClient.delete(`/api/loans/${id}/`);
  },

  // Approve loan
  async approveLoan(id: string, notes?: string): Promise<{ message: string; loan: Loan }> {
    return apiClient.post<{ message: string; loan: Loan }>(`/api/loans/${id}/approve/`, { notes });
  },

  // Disburse loan
  async disburseLoan(id: string): Promise<{ status: string }> {
    return apiClient.post<{ status: string }>(`/api/loans/${id}/disburse/`);
  },

  // Reject loan
  async rejectLoan(id: string, notes: string): Promise<{ message: string; loan: Loan }> {
    return apiClient.post<{ message: string; loan: Loan }>(`/api/loans/${id}/reject/`, { notes });
  },

  // Get loan schedule
  async getLoanSchedule(id: string): Promise<LoanSchedule[]> {
    return apiClient.get<LoanSchedule[]>(`/api/loans/${id}/schedule/`);
  },

  /** Condonaciones de mora del préstamo (incluye anuladas; la más reciente primero). */
  async getLateFeeWaivers(id: string): Promise<LateFeeWaiver[]> {
    return apiClient.get<LateFeeWaiver[]>(`/api/loans/${id}/late-fee-waivers/`);
  },

  /**
   * Condonar mora (permiso `late_fees.waive`): motivo y el código TOTP del dueño o un
   * administrador. Sin `items` el servidor condona toda la mora pendiente.
   */
  async waiveLateFee(id: string, body: WaiveLateFeeBody): Promise<WaiveLateFeeResponse> {
    return apiClient.post<WaiveLateFeeResponse>(`/api/loans/${id}/waive-late-fee/`, body);
  },

  /** Anular una condonación, con la misma autorización. */
  async voidLateFeeWaiver(
    loanId: string,
    waiverId: string,
    body: { reason: string; authorizer_id: number; code: string },
  ): Promise<{ waiver: LateFeeWaiver; loan: { outstanding_balance: string; mora_pendiente: string } }> {
    return apiClient.post(`/api/loans/${loanId}/late-fee-waivers/${waiverId}/void/`, body);
  },

  // Get loan payments
  async getLoanPayments(id: string): Promise<LoanPayment[]> {
    return apiClient.get<LoanPayment[]>(`/api/loans/${id}/payments/`);
  },

  // Get loan statistics
  async getStatistics(): Promise<LoanStatistics> {
    return apiClient.get<LoanStatistics>('/api/loans/statistics/');
  },

  // Download Balance de Cuotas PDF report (carta por defecto; ticket de 80 mm opcional)
  async downloadBalanceReport(id: string, formato?: FormatoBalance): Promise<void> {
    const q = formato ? `?formato=${formato}` : '';
    await descargarPdf(`/api/loans/${id}/balance_report/${q}`, `balance_cuotas_${id}.pdf`, 'Error al descargar el reporte');
  },

  /** Tabla de amortización en PDF (descarga): carta por defecto; ticket de 80 mm opcional. */
  async downloadAmortization(id: string, formato?: FormatoBalance): Promise<void> {
    const q = formato ? `?formato=${formato}` : '';
    await descargarPdf(`/api/loans/${id}/amortization-pdf/${q}`, `amortizacion_${id}.pdf`, 'Error al descargar la tabla de amortización');
  },

  /** Intimación de pago en PDF (descarga). Requiere contracts.create. */
  async downloadIntimacion(id: string): Promise<void> {
    await descargarPdf(`/api/loans/${id}/intimacion-pdf/`, `intimacion_${id}.pdf`, 'Error al descargar la intimación');
  },

  /** Comprobante de desembolso: ticket de 80 mm por defecto; carta opcional (400 si aún no se desembolsó). */
  async downloadDisbursementTicket(id: string, formato?: FormatoBalance): Promise<void> {
    const q = formato ? `?formato=${formato}` : '';
    await descargarPdf(`/api/loans/${id}/disbursement-ticket/${q}`, `desembolso_${id}.pdf`, 'Error al descargar el comprobante de desembolso');
  },
};

export interface WaiveLateFeeBody {
  items?: { schedule: string; amount: string }[];
  reason: string;
  authorizer_id: number;
  code: string;
}

export interface WaiveLateFeeResponse {
  waivers: LateFeeWaiver[];
  loan: { outstanding_balance: string; mora_pendiente: string };
}

/** Autorizador de reversos y condonaciones (GET /api/users/authorizers/). */
export interface ReverseAuthorizer {
  id: number;
  full_name: string;
  role_label: string;
}

/** Filtros de GET /api/loans/payments/ (y de su exportación). */
export interface PaymentFilters {
  /** Recibo, referencia, número de préstamo, nombre o cédula (con o sin guiones). */
  search?: string;
  status?: string;
  payment_method?: string;
  loan?: string;
  /** Pagos de todos los préstamos de un cliente. */
  loan__customer?: string;
  /** Id (entero) del usuario que registró el pago. */
  created_by?: number | string;
  /** «AAAA-MM» sobre la fecha del pago. */
  month?: string;
  date_from?: string;
  date_to?: string;
  /** payment_date, created_at, amount, payment_number, payment_method, status, loan__customer__first_name (con «-»). */
  ordering?: string;
}

/** GET /api/loans/payments/stats/?month=AAAA-MM. Montos por moneda; `pct` es sobre la moneda por defecto. */
export interface PaymentStats {
  today: { amount: Montos; count: number; field_count: number };
  month: { amount: Montos; count: number; late_fee_amount: Montos; late_fee_installments: number };
  /** Completados del mes por método, de mayor a menor monto en la moneda por defecto; los pagados sólo en otra moneda van al final (pct 0). */
  methods: { method: string; amount: Montos; pct: string }[];
  reversed_month: { amount: Montos; count: number };
  by_status: { completed: number; pending: number; failed: number; reversed: number; cancelled: number };
}

/** Cuota abierta en la vista previa del reparto. */
export interface PaymentPreviewCuota {
  schedule_id: string;
  numero: number;
  vence: string;
  mora: string;
  interes: string;
  capital: string;
  debe: string;
  vencida: boolean;
  dias_atraso: number;
}

/** Línea del reparto propuesto (tipo «cuota» o «abono»). */
export interface PaymentPreviewLinea {
  schedule_id: string | null;
  numero: number | null;
  tipo: 'cuota' | 'abono' | string;
  mora: string;
  interes: string;
  capital: string;
  interes_condonado: string;
  completa: boolean;
  falta: string;
}

/** POST /api/loans/payments/preview/ (no escribe nada). */
export interface PaymentPreview {
  cuotas: PaymentPreviewCuota[];
  atajos: { al_dia: string; cuota_mas_vieja: string; saldar: string };
  /** Cuotas restantes que «saldar» cobra completas, con su interés, por el mínimo de cuotas al saldar antes del plazo (0 si no aplica). */
  saldar_minimo_cuotas: number;
  /** null sin monto, con monto mayor que «saldar» o sin cronograma. */
  reparto: { lineas: PaymentPreviewLinea[]; total: string } | null;
  /** Texto en español listo para mostrar (p. ej. «El monto supera lo que se debe para saldar: RD$ X.»). */
  error: string | null;
  despues: { balance_capital: string; vencido_pendiente: string; pagadas: number; parcial: number | null; al_dia: boolean };
  mora_regla: {
    tipo: 'percentage' | 'fixed' | 'none' | string;
    monto: string | null;
    porcentaje: string | null;
    frecuencia: 'daily' | 'monthly' | 'one_time' | string;
    dias_gracia: number;
  };
  politica: {
    orden: ('late_fee' | 'interest' | 'principal')[];
    modo: 'por_cuota' | 'por_concepto';
    sobrante: 'abono_ultimas' | 'adelantar_cuotas';
  };
}

function paymentQuery(params?: object): string {
  const q = new URLSearchParams();
  Object.entries(params ?? {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') q.append(key, String(value));
  });
  return q.toString();
}

function hoyLocal(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const paymentsAPI = {
  // Lista paginada (20 por página) con filtros, búsqueda y orden del servidor
  async getPayments(
    params?: PaymentFilters & { page?: number; page_size?: number }
  ): Promise<PaginatedResponse<LoanPayment>> {
    return apiClient.get<PaginatedResponse<LoanPayment>>(`/api/loans/payments/?${paymentQuery(params)}`);
  },

  // KPIs y conteos por estado del mes (por defecto, el actual)
  async getStats(month?: string): Promise<PaymentStats> {
    const q = paymentQuery({ month });
    return apiClient.get<PaymentStats>(`/api/loans/payments/stats/${q ? `?${q}` : ''}`);
  },

  // Descarga el CSV con los mismos filtros, búsqueda y orden que la lista (sin paginar)
  async exportCsv(filters: PaymentFilters = {}): Promise<void> {
    const blob = await apiClient.get<Blob>(`/api/loans/payments/export/?${paymentQuery(filters)}`, {
      responseType: 'blob',
    });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pagos-${hoyLocal()}.csv`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  },

  // Vista previa del reparto (no registra nada); sin monto describe el estado actual
  async preview(body: { loan: string; amount?: string | null; payment_date?: string | null }): Promise<PaymentPreview> {
    return apiClient.post<PaymentPreview>('/api/loans/payments/preview/', body);
  },

  // Create payment
  async createPayment(data: Partial<LoanPayment>): Promise<LoanPayment> {
    return apiClient.post<LoanPayment>('/api/loans/payments/', data);
  },

  // Get payment
  async getPayment(id: string): Promise<LoanPayment> {
    return apiClient.get<LoanPayment>(`/api/loans/payments/${id}/`);
  },

  // Confirm payment
  async confirmPayment(id: string): Promise<{ message: string; payment: LoanPayment }> {
    return apiClient.post<{ message: string; payment: LoanPayment }>(
      `/api/loans/payments/${id}/confirm/`
    );
  },

  // Cancel payment (el motivo opcional queda en la auditoría)
  async cancelPayment(id: string, reason?: string): Promise<{ message: string }> {
    return apiClient.post<{ message: string }>(`/api/loans/payments/${id}/cancel/`, { reason });
  },

  // Reverse payment: exige `payments.void`, el motivo y el código TOTP de un autorizador
  // (dueño o administrador con 2FA, ver getReverseAuthorizers).
  async reversePayment(
    id: string,
    reason: string,
    authorizerId: number,
    code: string
  ): Promise<{ message: string }> {
    return apiClient.post<{ message: string }>(`/api/loans/payments/${id}/reverse/`, {
      reason,
      authorizer_id: authorizerId,
      code,
    });
  },

  // Quienes pueden autorizar un reverso: dueño y administradores con 2FA de la financiera
  async getReverseAuthorizers(): Promise<ReverseAuthorizer[]> {
    // Sin redirección a /access-denied: quien abre el diálogo ve el error ahí mismo.
    return apiClient.get<ReverseAuthorizer[]>('/api/users/authorizers/', { skipForbiddenRedirect: true });
  },

  /** Recibo en PDF para verlo o imprimirlo (el que se abre en otra pestaña). */
  async getReceiptPreview(id: string, formato?: FormatoRecibo): Promise<Blob> {
    const q = formato ? `?formato=${formato}` : '';
    return apiClient.get<Blob>(`/api/loans/payments/${id}/receipt-preview/${q}`, { responseType: 'blob' });
  },

  // Download payment receipt PDF (carta por defecto; ticket de 80 mm opcional)
  async downloadReceipt(id: string, formato?: FormatoRecibo): Promise<void> {
    const q = formato ? `?formato=${formato}` : '';
    await descargarPdf(`/api/loans/payments/${id}/receipt-pdf/${q}`, `recibo_pago_${id}.pdf`, 'Error al descargar el recibo');
  },
};

export const schedulesAPI = {
  /** Una cuota (p. ej. para saber de qué préstamo es). */
  async getSchedule(id: string): Promise<LoanSchedule> {
    return apiClient.get<LoanSchedule>(`/api/loans/schedules/${id}/`);
  },

  // Get overdue schedules
  async getOverdueSchedules(): Promise<LoanSchedule[]> {
    return apiClient.get<LoanSchedule[]>('/api/loans/schedules/overdue/');
  },

  // Get all schedules
  async getSchedules(params?: {
    page?: number;
    page_size?: number;
    loan?: string;
    status?: string;
  }): Promise<PaginatedResponse<LoanSchedule>> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value) queryParams.append(key, String(value));
      });
    }
    return apiClient.get<PaginatedResponse<LoanSchedule>>(
      `/api/loans/schedules/?${queryParams.toString()}`
    );
  },
};

export const collateralsAPI = {
  // Get all collaterals
  async getCollaterals(params?: {
    page?: number;
    loan?: string;
    collateral_type?: string;
    status?: string;
  }): Promise<PaginatedResponse<Collateral>> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value) queryParams.append(key, String(value));
      });
    }
    return apiClient.get<PaginatedResponse<Collateral>>(
      `/api/loans/collaterals/?${queryParams.toString()}`
    );
  },

  // Create collateral
  async createCollateral(data: Partial<Collateral> | FormData): Promise<Collateral> {
    if (data instanceof FormData) {
      return apiClient.post<Collateral>('/api/loans/collaterals/', data, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      });
    }
    return apiClient.post<Collateral>('/api/loans/collaterals/', data);
  },

  // Update collateral
  async updateCollateral(id: string, data: Partial<Collateral>): Promise<Collateral> {
    return apiClient.put<Collateral>(`/api/loans/collaterals/${id}/`, data);
  },

  // Release collateral
  async releaseCollateral(id: string): Promise<{ status: string }> {
    return apiClient.post<{ status: string }>(`/api/loans/collaterals/${id}/release/`);
  },

  // Liquidate collateral
  async liquidateCollateral(id: string): Promise<{ status: string }> {
    return apiClient.post<{ status: string }>(`/api/loans/collaterals/${id}/liquidate/`);
  },
};

export const collectionsAPI = {
  /** Compromiso de pago: ticket de 80 mm por defecto; carta opcional (400 si el contacto no trae promesa). */
  async downloadPromiseTicket(contactId: string, formato?: FormatoBalance): Promise<void> {
    const q = formato ? `?formato=${formato}` : '';
    await descargarPdf(
      `/api/loans/collection-contacts/${contactId}/promise-ticket/${q}`,
      `compromiso_pago_${contactId}.pdf`,
      'Error al descargar el compromiso de pago',
    );
  },

  // Reminders
  async getReminders(params?: {
    page?: number;
    status?: string;
    reminder_type?: string;
    channel?: string;
    loan?: string;
    customer?: string;
  }): Promise<PaginatedResponse<CollectionReminder>> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value) queryParams.append(key, String(value));
      });
    }
    return apiClient.get<PaginatedResponse<CollectionReminder>>(
      `/api/loans/collection-reminders/?${queryParams.toString()}`
    );
  },

  async getReminder(id: string): Promise<CollectionReminder> {
    return apiClient.get<CollectionReminder>(`/api/loans/collection-reminders/${id}/`);
  },

  async createReminder(data: CollectionReminderCreate): Promise<CollectionReminder> {
    return apiClient.post<CollectionReminder>('/api/loans/collection-reminders/', data);
  },

  async updateReminder(id: string, data: Partial<CollectionReminderCreate>): Promise<CollectionReminder> {
    return apiClient.put<CollectionReminder>(`/api/loans/collection-reminders/${id}/`, data);
  },

  async deleteReminder(id: string): Promise<void> {
    return apiClient.delete(`/api/loans/collection-reminders/${id}/`);
  },

  async sendReminder(id: string): Promise<{ message: string; reminder: CollectionReminder }> {
    return apiClient.post<{ message: string; reminder: CollectionReminder }>(
      `/api/loans/collection-reminders/${id}/send/`
    );
  },

  async cancelReminder(id: string): Promise<{ message: string }> {
    return apiClient.post<{ message: string }>(`/api/loans/collection-reminders/${id}/cancel/`);
  },

  async getPendingReminders(): Promise<CollectionReminder[]> {
    return apiClient.get<CollectionReminder[]>('/api/loans/collection-reminders/pending/');
  },

  async getScheduledToday(): Promise<CollectionReminder[]> {
    return apiClient.get<CollectionReminder[]>('/api/loans/collection-reminders/scheduled_today/');
  },

  // Contacts
  async getContacts(params?: {
    page?: number;
    contact_type?: string;
    outcome?: string;
    loan?: string;
    customer?: string;
    requires_escalation?: boolean;
    promise_kept?: boolean;
  }): Promise<PaginatedResponse<CollectionContact>> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
          queryParams.append(key, String(value));
        }
      });
    }
    return apiClient.get<PaginatedResponse<CollectionContact>>(
      `/api/loans/collection-contacts/?${queryParams.toString()}`
    );
  },

  async getContact(id: string): Promise<CollectionContact> {
    return apiClient.get<CollectionContact>(`/api/loans/collection-contacts/${id}/`);
  },

  async createContact(data: CollectionContactCreate): Promise<CollectionContact> {
    return apiClient.post<CollectionContact>('/api/loans/collection-contacts/', data);
  },

  async updateContact(id: string, data: Partial<CollectionContactCreate>): Promise<CollectionContact> {
    return apiClient.put<CollectionContact>(`/api/loans/collection-contacts/${id}/`, data);
  },

  async deleteContact(id: string): Promise<void> {
    return apiClient.delete(`/api/loans/collection-contacts/${id}/`);
  },

  async markPromiseKept(id: string): Promise<{ message: string }> {
    return apiClient.post<{ message: string }>(
      `/api/loans/collection-contacts/${id}/mark_promise_kept/`
    );
  },

  async markPromiseBroken(id: string): Promise<{ message: string }> {
    return apiClient.post<{ message: string }>(
      `/api/loans/collection-contacts/${id}/mark_promise_broken/`
    );
  },

  async escalateContact(id: string): Promise<{ message: string }> {
    return apiClient.post<{ message: string }>(
      `/api/loans/collection-contacts/${id}/escalate/`
    );
  },

  async getRequiringEscalation(): Promise<CollectionContact[]> {
    return apiClient.get<CollectionContact[]>(
      '/api/loans/collection-contacts/requiring_escalation/'
    );
  },

  async getPromisesDueToday(): Promise<CollectionContact[]> {
    return apiClient.get<CollectionContact[]>('/api/loans/collection-contacts/promises_due_today/');
  },

  async getBrokenPromises(): Promise<CollectionContact[]> {
    return apiClient.get<CollectionContact[]>('/api/loans/collection-contacts/broken_promises/');
  },

  async getContactsByCollector(params?: {
    user_id?: number;
    start_date?: string;
    end_date?: string;
  }): Promise<CollectionContact[]> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value) queryParams.append(key, String(value));
      });
    }
    return apiClient.get<CollectionContact[]>(
      `/api/loans/collection-contacts/by_collector/?${queryParams.toString()}`
    );
  },

  // Create guarantor
  async createGuarantor(data: any): Promise<any> {
    return apiClient.post<any>('/api/loans/guarantors/', data);
  },

  // Loan Calculator
  async calculateLoan(data: {
    principal_amount: string;
    interest_rate: string;
    term: number;
    payment_frequency: string;
    amortization_method: string;
    legal_fees?: string;
    legal_fees_condition?: string;
    start_date: string;
  }): Promise<any> {
    return apiClient.post<any>('/api/loans/calculate/', data);
  },
};

/** Dashboards por rol: cada bloque llega según los permisos del usuario. */
export const dashboardAPI = {
  /** `moneda`: la de los gráficos y tablas (por defecto, la de la financiera). */
  async getManager(period: ManagerPeriod = 'month', moneda?: string): Promise<ManagerDashboard> {
    const query = moneda ? `&moneda=${encodeURIComponent(moneda)}` : '';
    return apiClient.get<ManagerDashboard>(`/api/loans/dashboard/manager/?period=${period}${query}`);
  },

  /** `moneda`: la de la mora por tramo, la eficiencia y las cuotas de hoy (por defecto, la de la financiera). */
  async getCollections(period: CollectionsPeriod = 'today', moneda?: string): Promise<CollectionsDashboard> {
    const query = moneda ? `&moneda=${encodeURIComponent(moneda)}` : '';
    return apiClient.get<CollectionsDashboard>(`/api/loans/dashboard/collections/?period=${period}${query}`);
  },
};
