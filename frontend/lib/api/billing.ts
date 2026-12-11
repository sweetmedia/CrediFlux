import { apiClient } from './client';
import { descargarPdf } from './download';
import {
  Invoice,
  InvoiceCreate,
  FiscalSequence,
  DigitalCertificate,
  ECFSubmission,
  ECFProviderConfig,
  ECFProviderConfigUpdate,
  ECFProviderStatus,
  PendienteFactura,
  PendientesEcf,
} from '@/types/billing';
import { PaginatedResponse } from '@/types';

export const billingAPI = {
  // ============================================================
  // Invoices
  // ============================================================

  async getInvoices(params?: {
    page?: number;
    search?: string;
    status?: string;
    ecf_type?: string;
    origin?: string;
    loan?: string;
    page_size?: number;
    ordering?: string;
  }): Promise<PaginatedResponse<Invoice>> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value) queryParams.append(key, String(value));
      });
    }
    return apiClient.get<PaginatedResponse<Invoice>>(
      `/api/billing/invoices/?${queryParams.toString()}`
    );
  },

  /** Descarga el XML firmado (`<e-NCF>.xml`); con el cliente autenticado, que renueva el token. */
  async downloadXml(id: string, encf?: string | null): Promise<void> {
    await descargarPdf(
      `/api/billing/invoices/${id}/xml/`,
      `${encf || id}.xml`,
      'No se pudo descargar el XML del comprobante.',
    );
  },

  async getInvoice(id: string): Promise<Invoice> {
    return apiClient.get<Invoice>(`/api/billing/invoices/${id}/`);
  },

  async createInvoice(data: InvoiceCreate): Promise<Invoice> {
    return apiClient.post<Invoice>('/api/billing/invoices/', data);
  },

  async updateInvoice(id: string, data: Partial<InvoiceCreate>): Promise<Invoice> {
    return apiClient.patch<Invoice>(`/api/billing/invoices/${id}/`, data);
  },

  async deleteInvoice(id: string): Promise<void> {
    return apiClient.delete(`/api/billing/invoices/${id}/`);
  },

  // Generate e-CF XML
  async generateECF(id: string): Promise<Invoice> {
    return apiClient.post<Invoice>(`/api/billing/invoices/${id}/generate-ecf/`);
  },

  // Sign e-CF
  async signECF(id: string, certificateId?: string): Promise<Invoice> {
    return apiClient.post<Invoice>(`/api/billing/invoices/${id}/sign/`, {
      certificate_id: certificateId,
    });
  },

  // Submit to DGII
  async submitToDGII(id: string, environment?: string): Promise<{
    message: string;
    trackid: string;
    invoice: Invoice;
  }> {
    return apiClient.post(`/api/billing/invoices/${id}/submit-dgii/`, {
      environment: environment || 'testecf',
    });
  },

  // Check DGII status
  async checkDGIIStatus(id: string, environment?: string): Promise<{
    dgii_status: string;
    dgii_response: any;
    invoice: Invoice;
  }> {
    const params = environment ? `?environment=${environment}` : '';
    return apiClient.get(`/api/billing/invoices/${id}/dgii-status/${params}`);
  },

  // NexConnect: emitir en un paso (asigna e-NCF, firma y envía a la DGII)
  async emitInvoice(id: string): Promise<{
    message: string;
    status: string;
    ncf: string;
    invoice: Invoice;
  }> {
    return apiClient.post(`/api/billing/invoices/${id}/emit/`);
  },

  // NexConnect: consultar el estado actual
  async refreshInvoiceStatus(id: string): Promise<{
    status: string;
    is_final: boolean;
    invoice: Invoice;
  }> {
    return apiClient.post(`/api/billing/invoices/${id}/refresh-status/`);
  },

  // NexConnect: anular con una Nota de Crédito E34 (idempotente: reusa la E34 viva)
  async cancelInvoice(id: string, reason: string): Promise<{
    status: string;
    ncf: string;
    credit_note_id: string;
    created: boolean;
    message: string;
  }> {
    return apiClient.post('/api/billing/ecf-provider/cancel/', { invoice_id: id, reason });
  },

  // e-CF por cobro: pendientes, contador del menú y acciones
  async getPendientes(): Promise<PendientesEcf> {
    return apiClient.get<PendientesEcf>('/api/billing/invoices/pendientes/');
  },

  async getPendientesContador(): Promise<{ total: number }> {
    return apiClient.get<{ total: number }>('/api/billing/invoices/pendientes/contador/');
  },

  async reintentarComprobante(id: string): Promise<PendienteFactura> {
    return apiClient.post<PendienteFactura>(`/api/billing/invoices/${id}/reintentar/`);
  },

  /** 201: el comprobante nuevo en cola. 200 con `message`: ya no había nada que reemitir y el rechazado se canceló. */
  async reemitirComprobante(id: string): Promise<PendienteFactura & { message?: string }> {
    return apiClient.post<PendienteFactura & { message?: string }>(`/api/billing/invoices/${id}/reemitir/`);
  },

  /** Saca de la cola un comprobante que no avanza; con intentos hechos o una nota de reverso pide confirmación y motivo. */
  async cancelarComprobante(id: string, datos: { confirmar?: boolean; motivo?: string } = {}): Promise<PendienteFactura> {
    return apiClient.post<PendienteFactura>(`/api/billing/invoices/${id}/cancelar/`, datos);
  },

  async generarComprobanteDeCobro(payment: string): Promise<PendienteFactura> {
    return apiClient.post<PendienteFactura>('/api/billing/invoices/generar-de-cobro/', { payment });
  },

  // Get invoice submissions history
  async getInvoiceSubmissions(id: string): Promise<ECFSubmission[]> {
    return apiClient.get<ECFSubmission[]>(`/api/billing/invoices/${id}/submissions/`);
  },

  // ============================================================
  // Fiscal Sequences
  // ============================================================

  async getSequences(params?: {
    page?: number;
    ecf_type?: string;
    is_active?: boolean;
  }): Promise<PaginatedResponse<FiscalSequence>> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) queryParams.append(key, String(value));
      });
    }
    return apiClient.get<PaginatedResponse<FiscalSequence>>(
      `/api/billing/sequences/?${queryParams.toString()}`
    );
  },

  async getSequence(id: string): Promise<FiscalSequence> {
    return apiClient.get<FiscalSequence>(`/api/billing/sequences/${id}/`);
  },

  async createSequence(data: Partial<FiscalSequence>): Promise<FiscalSequence> {
    return apiClient.post<FiscalSequence>('/api/billing/sequences/', data);
  },

  async updateSequence(id: string, data: Partial<FiscalSequence>): Promise<FiscalSequence> {
    return apiClient.patch<FiscalSequence>(`/api/billing/sequences/${id}/`, data);
  },

  // ============================================================
  // Digital Certificates
  // ============================================================

  async getCertificates(): Promise<PaginatedResponse<DigitalCertificate>> {
    return apiClient.get<PaginatedResponse<DigitalCertificate>>(
      '/api/billing/certificates/'
    );
  },

  async getCertificate(id: string): Promise<DigitalCertificate> {
    return apiClient.get<DigitalCertificate>(`/api/billing/certificates/${id}/`);
  },

  async uploadCertificate(formData: FormData): Promise<DigitalCertificate> {
    return apiClient.post<DigitalCertificate>('/api/billing/certificates/', formData);
  },

  async deleteCertificate(id: string): Promise<void> {
    return apiClient.delete(`/api/billing/certificates/${id}/`);
  },

  // ============================================================
  // e-CF provider (tenant)
  // ============================================================

  async getProviderConfig(): Promise<ECFProviderConfig> {
    return apiClient.get<ECFProviderConfig>('/api/billing/ecf-provider/config/');
  },

  async updateProviderConfig(data: ECFProviderConfigUpdate): Promise<ECFProviderConfig> {
    return apiClient.patch<ECFProviderConfig>('/api/billing/ecf-provider/config/', data);
  },

  async testProviderConnection(): Promise<ECFProviderStatus> {
    return apiClient.get<ECFProviderStatus>('/api/billing/ecf-provider/status/');
  },

  // ============================================================
  // Submissions (read-only)
  // ============================================================

  async getSubmissions(params?: {
    page?: number;
    action?: string;
    environment?: string;
  }): Promise<PaginatedResponse<ECFSubmission>> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value) queryParams.append(key, String(value));
      });
    }
    return apiClient.get<PaginatedResponse<ECFSubmission>>(
      `/api/billing/submissions/?${queryParams.toString()}`
    );
  },
};
