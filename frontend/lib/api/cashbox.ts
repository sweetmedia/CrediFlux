/**
 * Cash Management API client
 */
import { apiClient } from './client';
import type { PaginatedResponse } from '@/types';
import type { BankAccount } from '@/types/constructora';
import type { Montos } from '@/lib/utils/montos';
import { descargarPdf } from './download';

export interface CashRegister {
  id: string;
  name: string;
  code: string;
  location: string;
  is_active: boolean;
  default_cashier: string | null;
  default_cashier_name: string;
}

export interface CashSession {
  id: string;
  register: string;
  register_name: string;
  cashier: string;
  cashier_name: string;
  opened_at: string;
  /** Código ISO de la moneda del objeto (USD, DOP…). */
  currency: string;
  opening_balance: number;
  opening_notes: string;
  closed_at: string | null;
  closing_balance: number | null;
  expected_balance: number | null;
  difference: number | null;
  closing_notes: string;
  status: string;
  status_display: string;
  total_inflows: number;
  total_outflows: number;
  /** Entradas menos salidas en cada moneda distinta de la de la sesión: no cuentan en el cuadre. */
  otras_monedas: Montos;
}

export interface CashMovement {
  id: string;
  session: string;
  movement_type: 'inflow' | 'outflow';
  type_display: string;
  category: string;
  category_display: string;
  /** Código ISO de la moneda del objeto (USD, DOP…). */
  currency: string;
  amount: number;
  description: string;
  reference: string;
  customer_name: string;
  recorded_by_name: string;
  created_at: string;
}

export interface SessionSummary {
  session_id: string;
  register: string;
  status: string;
  /** Moneda de la sesión: la única que cuentan los totales, el esperado y la diferencia. */
  currency: string;
  opened_at: string;
  closed_at: string | null;
  opening_balance: number;
  total_inflows: number;
  total_outflows: number;
  expected_balance: number;
  closing_balance: number | null;
  difference: number | null;
  inflows_by_category: { category: string; total: number }[];
  outflows_by_category: { category: string; total: number }[];
  /** Movimientos en otra moneda, aparte del cuadre (`{}` si no hay). */
  otras_monedas: Montos;
  movement_count: number;
}

export const cashboxAPI = {
  // Registers
  async getRegisters(): Promise<CashRegister[]> {
    const data = await apiClient.get<any>('/api/cashbox/registers/');
    return Array.isArray(data) ? data : data.results || [];
  },

  async createRegister(data: Partial<CashRegister>): Promise<CashRegister> {
    return apiClient.post<CashRegister>('/api/cashbox/registers/', data);
  },

  // Sessions
  async getSessions(params?: { register?: string; status?: string }): Promise<CashSession[]> {
    const qp = new URLSearchParams();
    if (params?.register) qp.append('register', params.register);
    if (params?.status) qp.append('status', params.status);
    const data = await apiClient.get<any>(`/api/cashbox/sessions/?${qp.toString()}`);
    return Array.isArray(data) ? data : data.results || [];
  },

  async getActiveSessions(options: { skipForbiddenRedirect?: boolean } = {}): Promise<CashSession[]> {
    return apiClient.get<CashSession[]>('/api/cashbox/sessions/active/', options.skipForbiddenRedirect ? { skipForbiddenRedirect: true } : undefined);
  },

  async openSession(data: { register: string; opening_balance: number; opening_notes?: string }): Promise<CashSession> {
    return apiClient.post<CashSession>('/api/cashbox/sessions/open/', data);
  },

  async closeSession(sessionId: string, data: { closing_balance: number; closing_notes?: string }): Promise<CashSession> {
    return apiClient.post<CashSession>(`/api/cashbox/sessions/${sessionId}/close/`, data);
  },

  /** Cierre de caja en PDF (carta o ticket de 80 mm). Sólo sesiones cerradas. */
  async downloadClosePdf(sessionId: string, formato: 'carta' | 'ticket' = 'carta'): Promise<void> {
    await descargarPdf(
      `/api/cashbox/sessions/${sessionId}/close-pdf/?formato=${formato}`,
      `cierre_caja_${sessionId}.pdf`,
      'Error al descargar el cierre de caja',
    );
  },

  async getSessionSummary(sessionId: string): Promise<SessionSummary> {
    return apiClient.get<SessionSummary>(`/api/cashbox/sessions/${sessionId}/summary/`);
  },

  async getSessionMovements(sessionId: string): Promise<CashMovement[]> {
    return apiClient.get<CashMovement[]>(`/api/cashbox/sessions/${sessionId}/movements/`);
  },

  // Movements
  async createMovement(data: any): Promise<CashMovement> {
    return apiClient.post<CashMovement>('/api/cashbox/movements/', data);
  },

  async getMovements(params?: { session?: string; movement_type?: string; category?: string }): Promise<CashMovement[]> {
    const qp = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([k, v]) => { if (v) qp.append(k, v); });
    }
    const data = await apiClient.get<any>(`/api/cashbox/movements/?${qp.toString()}`);
    return Array.isArray(data) ? data : data.results || [];
  },
};

// Cuentas de banco (`/api/cashbox/bank-accounts/`): sin DELETE, una cuenta con movimientos se desactiva.
export type BankAccountInput = Pick<BankAccount, 'bank_name' | 'name' | 'number_last4' | 'currency'> &
  Partial<Pick<BankAccount, 'is_active'>>;

export const bankAccountsAPI = {
  /** Todas las cuentas (hasta 500); `active: true` pide sólo las activas. */
  async list(params: { active?: boolean } = {}): Promise<BankAccount[]> {
    // Un 403 (falta `cashbox.view`) no manda a «acceso denegado»: quien lo llama explica el permiso.
    const data = await apiClient.get<PaginatedResponse<BankAccount> | BankAccount[]>('/api/cashbox/bank-accounts/', {
      params: { ...(params.active ? { active: 1 } : {}), page_size: 500 },
      skipForbiddenRedirect: true,
    });
    return Array.isArray(data) ? data : data.results;
  },

  async create(data: BankAccountInput): Promise<BankAccount> {
    return apiClient.post<BankAccount>('/api/cashbox/bank-accounts/', data, { skipForbiddenRedirect: true });
  },

  async update(id: string, data: Partial<BankAccountInput>): Promise<BankAccount> {
    return apiClient.patch<BankAccount>(`/api/cashbox/bank-accounts/${id}/`, data, { skipForbiddenRedirect: true });
  },
};
