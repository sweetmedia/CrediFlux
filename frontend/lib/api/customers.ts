import { apiClient } from './client';
import type { Montos } from '@/lib/utils/montos';
import { Customer, PaginatedResponse, Loan, CustomerStatistics } from '@/types';

export const customersAPI = {
  // Get all customers
  async getCustomers(params?: {
    page?: number;
    page_size?: number;
    search?: string;
    status?: string;
    employment_status?: string;
    /** Sólo clientes con un préstamo en mora. */
    in_arrears?: boolean;
    /** Orden del servidor, p. ej. `-_total_balance` (ver CustomerViewSet.ordering_fields). */
    ordering?: string;
  }, config?: { skipForbiddenRedirect?: boolean }): Promise<PaginatedResponse<CustomerListItem>> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value) queryParams.append(key, String(value));
      });
    }
    return apiClient.get<PaginatedResponse<CustomerListItem>>(
      `/api/loans/customers/?${queryParams.toString()}`,
      config
    );
  },

  /** Conteos de la lista (pestañas y KPI); respeta la búsqueda. */
  async getStats(params?: { search?: string }): Promise<CustomerStats> {
    const q = params?.search ? `?search=${encodeURIComponent(params.search)}` : '';
    return apiClient.get<CustomerStats>(`/api/loans/customers/stats/${q}`);
  },

  /** Guarda sólo los campos que cambiaron. */
  async patchCustomer(id: string, data: Partial<Customer>): Promise<Customer> {
    return apiClient.patch<Customer>(`/api/loans/customers/${id}/`, data);
  },

  /** Estado de cuenta en PDF (con el token de la sesión); `incluirIncumplidos` suma los préstamos en mora. */
  async getStatementPdf(id: string, incluirIncumplidos = false): Promise<Blob> {
    const q = incluirIncumplidos ? '?incluir_incumplidos=1' : '';
    return apiClient.get<Blob>(`/api/loans/customers/${id}/statement-preview/${q}`, { responseType: 'blob' });
  },

  // Get customer by ID
  async getCustomer(id: string, config?: { skipForbiddenRedirect?: boolean }): Promise<Customer> {
    return apiClient.get<Customer>(`/api/loans/customers/${id}/`, config);
  },

  // Create customer
  async createCustomer(data: Partial<Customer>): Promise<Customer> {
    return apiClient.post<Customer>('/api/loans/customers/', data);
  },

  // Update customer
  async updateCustomer(id: string, data: Partial<Customer>): Promise<Customer> {
    return apiClient.put<Customer>(`/api/loans/customers/${id}/`, data);
  },

  // Delete customer
  async deleteCustomer(id: string): Promise<void> {
    return apiClient.delete(`/api/loans/customers/${id}/`);
  },

  // Get customer's loans
  async getCustomerLoans(id: string): Promise<Loan[]> {
    return apiClient.get<Loan[]>(`/api/loans/customers/${id}/loans/`);
  },

  // Get customer statistics
  async getCustomerStatistics(id: string): Promise<CustomerStatistics> {
    return apiClient.get<CustomerStatistics>(`/api/loans/customers/${id}/statistics/`);
  },

  /** ¿La cédula ya es de un cliente y garantiza préstamos de otros? */
  async guarantorCheck(idNumber: string): Promise<GuarantorCheckResult> {
    return apiClient.get<GuarantorCheckResult>(
      `/api/loans/customers/guarantor-check/?id_number=${encodeURIComponent(idNumber)}`
    );
  },
};

/** Fila de GET /customers/ (conteos, balance, último pago y mora anotados en la BD). */
export interface CustomerListItem {
  id: string;
  customer_id: string;
  first_name: string;
  last_name: string;
  full_name: string;
  nickname?: string;
  email?: string;
  phone?: string;
  id_type?: string;
  id_number: string;
  city?: string;
  state?: string;
  monthly_income?: number | null;
  monthly_income_currency?: string;
  status: 'active' | 'inactive' | 'blacklisted';
  total_loans: number;
  active_loans: number;
  /** Saldo vivo por moneda (`{}` sin préstamos activos). */
  total_balance: Montos;
  last_payment_date: string | null;
  in_arrears: boolean;
  days_in_arrears: number;
  created_at: string;
}

export interface CustomerStats {
  total: number;
  active: number;
  inactive: number;
  in_arrears: number;
  blacklisted: number;
  new_this_month: number;
}

/** Préstamo de otro cliente garantizado por esta cédula (sin loans.view sólo trae el cliente). */
export interface GuaranteedLoan {
  customer_id: string;
  customer_name: string;
  loan_id?: string;
  loan_number?: string;
  status?: string;
}

export interface GuarantorCheckResult {
  is_customer: boolean;
  customer_id: string | null;
  guarantor_of: GuaranteedLoan[];
}

export type CustomerReferenceRelationship = 'familiar' | 'personal' | 'laboral' | 'comercial';

export interface CustomerReference {
  id: string;
  customer: string;
  full_name: string;
  phone: string;
  relationship: CustomerReferenceRelationship;
  relationship_display?: string;
  notes?: string;
  created_at?: string;
}

export const referencesAPI = {
  async list(customerId: string): Promise<CustomerReference[]> {
    const res = await apiClient.get<any>(`/api/loans/customer-references/?customer=${customerId}`);
    return res.results || res;
  },

  async create(
    data: Omit<CustomerReference, 'id' | 'relationship_display' | 'created_at'>
  ): Promise<CustomerReference> {
    return apiClient.post<CustomerReference>('/api/loans/customer-references/', data);
  },

  async remove(id: string): Promise<void> {
    return apiClient.delete(`/api/loans/customer-references/${id}/`);
  },
};
