import { apiClient } from './client';
import { Customer, PaginatedResponse, Loan, CustomerStatistics } from '@/types';

export const customersAPI = {
  // Get all customers
  async getCustomers(params?: {
    page?: number;
    page_size?: number;
    search?: string;
    status?: string;
    employment_status?: string;
  }): Promise<PaginatedResponse<Customer>> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value) queryParams.append(key, String(value));
      });
    }
    return apiClient.get<PaginatedResponse<Customer>>(
      `/api/loans/customers/?${queryParams.toString()}`
    );
  },

  // Get customer by ID
  async getCustomer(id: string): Promise<Customer> {
    return apiClient.get<Customer>(`/api/loans/customers/${id}/`);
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
