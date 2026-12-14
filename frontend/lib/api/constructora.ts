/**
 * API del módulo Constructora: una función por ruta de `backend/apps/constructora/urls.py`.
 * Las páginas no llaman a `apiClient` directo; usan estas funciones (vía `hooks/useConstructora`).
 *
 * Las escrituras mandan `skipForbiddenRedirect`: un 403 aquí es un permiso fino del módulo
 * (p. ej. `tasa_sin_permiso`) que la pantalla explica, no un «acceso denegado» de toda la página.
 * Los `…PdfUrl` devuelven la ruta relativa al API: se abren con `openPdf`/`downloadPdf`
 * (`lib/api/download.ts`), que mandan el JWT.
 */
import type { FormatoImpreso } from '@/lib/constructora/print';
import { apiClient } from './client';
import type { PaginatedResponse } from '@/types';
import { paymentFormData } from '@/lib/constructora/payment';
import type {
  Building, BulkUnitsBody, BulkUnitsResult, CancelSaleResult, Commission, CommissionSummaryRow,
  CommissionsParams, ConstructoraRules, ConstructoraSettings, ConstructoraSettingsPatch, InventoryParams, Lead, LeadsListParams, ManualRate,
  NotificationChannel, PayCommissionBody, PayCommissionsBatchBody, PayCommissionsBatchResult, PlanPreview, PlanPreviewBody,
  PlanRevision, Project, ProjectPhoto, ProjectRulesPatch, ProjectSummary, RateBody, RegisterPaymentBody, ReplanBody, ReplanPreview,
  ReplanResult, Sale, SaleCreateBody, SaleDetail, SaleDraft, SaleDraftBody, SaleNotification, SalePayment, SalesListParams, Seller, SellerBody, SellerCandidate,
  SellerKind, TodayRate, TotpAuthorization, Unit, UnitType, VoidPaymentBody,
} from '@/types/constructora';

const BASE = '/api/constructora';
const WRITE = { skipForbiddenRedirect: true } as const;
const multipart = { ...WRITE, headers: { 'Content-Type': 'multipart/form-data' } };

type Params = Record<string, string | number | boolean | undefined>;
const list = <T>(path: string, params?: object, quiet = false) =>
  apiClient.get<PaginatedResponse<T>>(`${BASE}/${path}/`, {
    params: params as Params | undefined,
    ...(quiet ? WRITE : {}),
  });

/** Una fila del equipo (`/api/users/team/`); sólo lo que usa «Asignar». */
export interface TeamMemberRow { id: number; full_name?: string; first_name?: string; last_name?: string; email?: string; is_active?: boolean }

const TEAM_MAX_PAGES = 50;

const conFormato = (formato?: FormatoImpreso) => (formato ? `?formato=${formato}` : '');

export const constructoraAPI = {
  /**
   * Todo el equipo: ese endpoint pagina de 20 en 20 y no admite `page_size`, así que se sigue `next`
   * hasta el final. Un 403 (falta `team.view`) no manda a «acceso denegado»: «Asignar» lo explica.
   */
  async listTeam(): Promise<TeamMemberRow[]> {
    const out: TeamMemberRow[] = [];
    for (let page = 1; page <= TEAM_MAX_PAGES; page += 1) {
      const res = await apiClient.get<PaginatedResponse<TeamMemberRow> | TeamMemberRow[]>('/api/users/team/', {
        params: { page }, skipForbiddenRedirect: true,
      });
      if (Array.isArray(res)) return res;
      out.push(...res.results);
      if (!res.next) break;
    }
    return out;
  },

  // Proyectos
  /** Las lecturas del asistente de venta no mandan a /access-denied: el paso explica qué permiso falta. */
  listProjects: (params?: { status?: string; page?: number; page_size?: number }) => list<Project>('projects', params, true),
  projectsSummary: () => apiClient.get<ProjectSummary[]>(`${BASE}/projects/summary/`),
  getProject: (id: string) => apiClient.get<Project>(`${BASE}/projects/${id}/`, WRITE),
  /** Alta (`id` null) o edición; va en multipart por la foto. */
  saveProject: (id: string | null, body: FormData) =>
    id === null
      ? apiClient.post<Project>(`${BASE}/projects/`, body, multipart)
      : apiClient.patch<Project>(`${BASE}/projects/${id}/`, body, multipart),
  /** Reglas del proyecto (publicar precio, avisos, comisión) en JSON: sólo los campos que cambian; exige `constructora.settings`. */
  patchProject: (id: string, body: ProjectRulesPatch) => apiClient.patch<Project>(`${BASE}/projects/${id}/`, body, WRITE),
  deleteProject: (id: string) => apiClient.delete<void>(`${BASE}/projects/${id}/`, WRITE),
  /** Foto nueva al final de la galería (multipart: `image` + `caption`). */
  uploadProjectPhoto: (projectId: string, file: File, caption = '') => {
    const form = new FormData();
    form.append('image', file);
    if (caption) form.append('caption', caption);
    return apiClient.post<ProjectPhoto>(`${BASE}/projects/${projectId}/photos/`, form, multipart);
  },
  updateProjectPhoto: (projectId: string, photoId: string, caption: string) =>
    apiClient.patch<ProjectPhoto>(`${BASE}/projects/${projectId}/photos/${photoId}/`, { caption }, WRITE),
  deleteProjectPhoto: (projectId: string, photoId: string) =>
    apiClient.delete<void>(`${BASE}/projects/${projectId}/photos/${photoId}/`, WRITE),
  /** `ids`: todas las fotos del proyecto en el orden nuevo (la primera queda de portada). */
  reorderProjectPhotos: (projectId: string, ids: string[]) =>
    apiClient.post<ProjectPhoto[]>(`${BASE}/projects/${projectId}/photos/reorder/`, { ids }, WRITE),
  projectUnits: (id: string) => apiClient.get<Unit[]>(`${BASE}/projects/${id}/units/`, WRITE),

  // Edificios, tipos de unidad y unidades
  listBuildings: (params?: InventoryParams) => list<Building>('buildings', params, true),
  createBuilding: (body: Partial<Building>) => apiClient.post<Building>(`${BASE}/buildings/`, body, WRITE),
  updateBuilding: (id: string, body: Partial<Building>) =>
    apiClient.patch<Building>(`${BASE}/buildings/${id}/`, body, WRITE),
  deleteBuilding: (id: string) => apiClient.delete<void>(`${BASE}/buildings/${id}/`, WRITE),
  bulkUnits: (buildingId: string, body: BulkUnitsBody) =>
    apiClient.post<BulkUnitsResult>(`${BASE}/buildings/${buildingId}/units/bulk/`, body, WRITE),

  listUnitTypes: (params?: InventoryParams) => list<UnitType>('unit-types', params),
  saveUnitType: (id: string | null, body: FormData) =>
    id === null
      ? apiClient.post<UnitType>(`${BASE}/unit-types/`, body, multipart)
      : apiClient.patch<UnitType>(`${BASE}/unit-types/${id}/`, body, multipart),
  deleteUnitType: (id: string) => apiClient.delete<void>(`${BASE}/unit-types/${id}/`, WRITE),

  listUnits: (params?: InventoryParams) => list<Unit>('units', params),
  getUnit: (id: string) => apiClient.get<Unit>(`${BASE}/units/${id}/`, WRITE),
  saveUnit: (id: string | null, body: FormData) =>
    id === null
      ? apiClient.post<Unit>(`${BASE}/units/`, body, multipart)
      : apiClient.patch<Unit>(`${BASE}/units/${id}/`, body, multipart),
  deleteUnit: (id: string) => apiClient.delete<void>(`${BASE}/units/${id}/`, WRITE),

  // Ventas
  planPreview: (body: PlanPreviewBody) => apiClient.post<PlanPreview>(`${BASE}/plan-preview/`, body, WRITE),
  listSales: (params?: SalesListParams) => list<Sale>('sales', params),
  getSale: (id: string) => apiClient.get<SaleDetail>(`${BASE}/sales/${id}/`, WRITE),
  createSale: (body: SaleCreateBody) => apiClient.post<SaleDetail>(`${BASE}/sales/`, body, WRITE),
  /** Con `cancel_requires_totp` el servidor pide además `authorizer_id` + `code` (como anular un pago). */
  cancelSale: (saleId: string, reason: string, authorization?: TotpAuthorization) =>
    apiClient.post<CancelSaleResult>(`${BASE}/sales/${saleId}/cancel/`, { reason, ...authorization }, WRITE),
  /** Pone el co-comprador (id de cliente) o lo quita (`null`). */
  setCoBuyer: (saleId: string, coBuyer: string | null) =>
    apiClient.patch<SaleDetail>(`${BASE}/sales/${saleId}/co-buyer/`, { co_buyer: coBuyer }, WRITE),
  /** Fecha de firma de la promesa (`AAAA-MM-DD`) o `null` para borrarla. */
  setPromiseSigned: (saleId: string, date: string | null) =>
    apiClient.post<SaleDetail>(`${BASE}/sales/${saleId}/promise-signed/`, { date }, WRITE),
  deliverSale: (saleId: string) => apiClient.post<SaleDetail>(`${BASE}/sales/${saleId}/deliver/`, {}, WRITE),
  /** Ruta del CSV de la lista (mismos filtros): se baja con `downloadFile`. */
  salesExportUrl: () => `${BASE}/sales/export/`,

  // Vendedores y borradores del asistente (sin paginar)
  listSellers: () => apiClient.get<Seller[]>(`${BASE}/sellers/`, WRITE),
  /** Crea o cambia la ficha del vendedor (`id` es el del usuario); exige `constructora.settings`. */
  sellerCandidates: () => apiClient.get<SellerCandidate[]>(`${BASE}/sellers/candidates/`, WRITE),
  createSeller: (body: SellerBody) => apiClient.post<Seller>(`${BASE}/sellers/`, body, WRITE),
  putSeller: (id: string, body: SellerBody) => apiClient.put<Seller>(`${BASE}/sellers/${id}/`, body, WRITE),
  uploadSellerPhoto: (id: string, file: File) => {
    const form = new FormData();
    form.append('image', file);
    return apiClient.post<Seller>(`${BASE}/sellers/${id}/photo/`, form, multipart);
  },
  deleteSellerPhoto: (id: string) => apiClient.delete<Seller>(`${BASE}/sellers/${id}/photo/`, WRITE),
  listSaleDrafts: () => apiClient.get<SaleDraft[]>(`${BASE}/sale-drafts/`),
  getSaleDraft: (id: string) => apiClient.get<SaleDraft>(`${BASE}/sale-drafts/${id}/`),
  createSaleDraft: (body: SaleDraftBody) => apiClient.post<SaleDraft>(`${BASE}/sale-drafts/`, body, WRITE),
  updateSaleDraft: (id: string, body: SaleDraftBody) =>
    apiClient.patch<SaleDraft>(`${BASE}/sale-drafts/${id}/`, body, WRITE),
  deleteSaleDraft: (id: string) => apiClient.delete<void>(`${BASE}/sale-drafts/${id}/`, WRITE),

  // Pagos
  listPayments: (saleId: string) => apiClient.get<SalePayment[]>(`${BASE}/sales/${saleId}/payments/`),
  /** Con comprobante va en multipart (campos como texto, `item_ids` repetido); sin él, en JSON. */
  registerPayment: (saleId: string, body: RegisterPaymentBody, voucher?: File | null) =>
    voucher
      ? apiClient.post<SalePayment>(`${BASE}/sales/${saleId}/payments/`, paymentFormData(body, voucher), multipart)
      : apiClient.post<SalePayment>(`${BASE}/sales/${saleId}/payments/`, body, WRITE),
  /** Pone o cambia el comprobante de un pago (multipart, campo `voucher`). */
  setVoucher: (paymentId: string, file: File) => {
    const form = new FormData();
    form.append('voucher', file);
    return apiClient.post<SalePayment>(`${BASE}/payments/${paymentId}/voucher/`, form, multipart);
  },
  clearVoucher: (paymentId: string) => apiClient.delete<SalePayment>(`${BASE}/payments/${paymentId}/voucher/`, WRITE),
  confirmDeposit: (paymentId: string) =>
    apiClient.post<SalePayment>(`${BASE}/payments/${paymentId}/confirm-deposit/`, {}, WRITE),
  /** Anula con la autorización TOTP de un dueño o administrador (`authorizer_id` + `code`). */
  voidPayment: (paymentId: string, body: VoidPaymentBody) =>
    apiClient.post<SalePayment>(`${BASE}/payments/${paymentId}/void/`, body, WRITE),

  // Reacomodo del plan
  replanPreview: (saleId: string, body: ReplanBody) =>
    apiClient.post<ReplanPreview>(`${BASE}/sales/${saleId}/plan/preview/`, body, WRITE),
  replan: (saleId: string, body: ReplanBody) =>
    apiClient.post<ReplanResult>(`${BASE}/sales/${saleId}/plan/`, body, WRITE),
  planRevisions: (saleId: string) => apiClient.get<PlanRevision[]>(`${BASE}/sales/${saleId}/plan/revisions/`),

  // Avisos al comprador
  notifications: (saleId: string) => apiClient.get<SaleNotification[]>(`${BASE}/sales/${saleId}/notifications/`),
  /** `channels` vacío = los canales del proyecto. */
  sendBalance: (saleId: string, channels: NotificationChannel[]) =>
    apiClient.post<SaleNotification[]>(`${BASE}/sales/${saleId}/send-balance/`, { channels }, WRITE),
  setNotifyBuyer: (saleId: string, enabled: boolean) =>
    apiClient.post<SaleDetail>(`${BASE}/sales/${saleId}/notify-buyer/`, { enabled }, WRITE),

  // Tasa de cambio
  /** Sin `date`, la tasa de hoy; con ella, la que el servidor usaría para un pago de esa fecha. */
  todayRate: (date?: string) =>
    date
      ? apiClient.get<TodayRate>(`${BASE}/exchange-rates/today/`, { params: { date } })
      : apiClient.get<TodayRate>(`${BASE}/exchange-rates/today/`),
  listRates: () => apiClient.get<ManualRate[]>(`${BASE}/exchange-rates/`),
  setRate: (body: RateBody) => apiClient.post<ManualRate>(`${BASE}/exchange-rates/`, body, WRITE),

  // Configuración del módulo
  /** Reglas de comportamiento (sin secretos) para quien ve ventas; lo usan detalle, pago y reacomodo. */
  getRules: () => apiClient.get<ConstructoraRules>(`${BASE}/settings/rules/`, WRITE),
  getSettings: () => apiClient.get<ConstructoraSettings>(`${BASE}/settings/`),
  patchSettings: (body: ConstructoraSettingsPatch) =>
    apiClient.patch<ConstructoraSettings>(`${BASE}/settings/`, body, WRITE),
  /** Cuántas separaciones sin pago se cancelarían solas con `days` días de bloqueo (antes de guardar el ajuste). */
  holdImpact: (days: number) => apiClient.get<{ count: number }>(`${BASE}/settings/hold-impact/`, { params: { days }, ...WRITE }),
  /** Ruta del PDF de ejemplo de la promesa (POST con `{promise_clauses}`): se abre con `openPdf(ruta, cuerpo)`. */
  promisePreviewUrl: () => `${BASE}/settings/promise-preview/`,
  rotateKey: () => apiClient.post<{ public_key: string }>(`${BASE}/settings/rotate-key/`, {}, WRITE),

  // Prospectos
  listLeads: (params?: LeadsListParams) => list<Lead>('leads', params),
  getLead: (id: string) => apiClient.get<Lead>(`${BASE}/leads/${id}/`, WRITE),
  createLead: (body: Partial<Lead>) => apiClient.post<Lead>(`${BASE}/leads/`, body, WRITE),
  updateLead: (id: string, body: Partial<Lead>) => apiClient.patch<Lead>(`${BASE}/leads/${id}/`, body, WRITE),
  /** Ruta del CSV de prospectos (mismos filtros que la lista): se baja con `downloadFile`. */
  leadsExportUrl: () => `${BASE}/leads/export/`,

  // Comisiones
  listCommissions: (params?: CommissionsParams) => list<Commission>('commissions', params),
  commissionsSummary: (params?: Omit<CommissionsParams, 'status' | 'page' | 'page_size'>) =>
    apiClient.get<CommissionSummaryRow[]>(`${BASE}/commissions/summary/`, { params: params as Params | undefined }),
  setCommissionAmount: (id: string, body: { amount: string; reason?: string }) =>
    apiClient.patch<Commission>(`${BASE}/commissions/${id}/`, body, WRITE),
  earnCommission: (id: string) => apiClient.post<Commission>(`${BASE}/commissions/${id}/earn/`, {}, WRITE),
  payCommission: (id: string, body: PayCommissionBody) =>
    apiClient.post<Commission>(`${BASE}/commissions/${id}/pay/`, body, WRITE),
  /** Paga varias comisiones `ganada` de una moneda: todas o ninguna. */
  payCommissionsBatch: (body: PayCommissionsBatchBody) =>
    apiClient.post<PayCommissionsBatchResult>(`${BASE}/commissions/pay-batch/`, body, WRITE),
  /** Ruta del CSV de comisiones (mismos filtros que la lista): se baja con `downloadFile`. */
  commissionsExportUrl: () => `${BASE}/commissions/export/`,
  cancelCommission: (id: string, reason: string) =>
    apiClient.post<Commission>(`${BASE}/commissions/${id}/cancel/`, { reason }, WRITE),

  // Impresos PDF (rutas para `openPdf` / `downloadPdf`)
  /** Balance, recibo y comprobante de comisión salen en carta o, con `formato: 'ticket'`, en 80 mm. */
  balancePdfUrl: (saleId: string, formato?: FormatoImpreso) => `${BASE}/sales/${saleId}/balance.pdf${conFormato(formato)}`,
  statementPdfUrl: (saleId: string) => `${BASE}/sales/${saleId}/statement.pdf`,
  promisePdfUrl: (saleId: string) => `${BASE}/sales/${saleId}/promise.pdf`,
  receiptPdfUrl: (paymentId: string, formato?: FormatoImpreso) => `${BASE}/payments/${paymentId}/receipt.pdf${conFormato(formato)}`,
  commissionReceiptPdfUrl: (commissionId: string, formato?: FormatoImpreso) =>
    `${BASE}/commissions/${commissionId}/receipt.pdf${conFormato(formato)}`,
  /** Comprobante del pago (PDF o imagen): se abre con `openFile`. */
  voucherUrl: (paymentId: string) => `${BASE}/payments/${paymentId}/voucher/`,
};
