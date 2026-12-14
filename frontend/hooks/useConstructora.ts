/**
 * Hooks de TanStack Query del módulo Constructora. Claves `['constructora', recurso, params]`;
 * toda mutación invalida `['constructora']` entero (una venta cambia unidades, comisiones, resúmenes…).
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';
import { bankAccountsAPI, cashboxAPI } from '@/lib/api/cashbox';
import { constructoraAPI } from '@/lib/api/constructora';
import type { CommissionsParams, InventoryParams, LeadsListParams, ReplanBody, SalesListParams } from '@/types/constructora';

export const CONSTRUCTORA_KEY = ['constructora'] as const;

/** Opciones comunes: `enabled` deja a la página esperar un id o un permiso antes de pedir. */
type Opts = { enabled?: boolean };

const STALE = 30 * 1000;

/** Códigos de error que dicen que lo que la pantalla muestra ya no es cierto. */
const STALE_CODES = new Set(['ya_anulado', 'ya_confirmado', 'venta_entregada', 'venta_cerrada', 'estado', 'no_ganada', 'no_existe']);

function useRead<T>(
  key: readonly unknown[],
  queryFn: () => Promise<T>,
  { enabled = true }: Opts = {},
  extra: Partial<UseQueryOptions<T>> = {},
) {
  return useQuery<T>({ queryKey: [...CONSTRUCTORA_KEY, ...key], queryFn, enabled, staleTime: STALE, ...extra });
}

export const useProjects = (params?: Parameters<typeof constructoraAPI.listProjects>[0], o?: Opts) =>
  useRead(['projects', params], () => constructoraAPI.listProjects(params), o);

export const useProjectsSummary = (o?: Opts) => useRead(['projects-summary'], () => constructoraAPI.projectsSummary(), o);

export const useProject = (id: string | undefined, o?: Opts) =>
  useRead(['project', id], () => constructoraAPI.getProject(id as string), { enabled: !!id && o?.enabled !== false });

export const useProjectUnits = (id: string | undefined, o?: Opts) =>
  useRead(['project-units', id], () => constructoraAPI.projectUnits(id as string), { enabled: !!id && o?.enabled !== false });

export const useBuildings = (params?: InventoryParams, o?: Opts) =>
  useRead(['buildings', params], () => constructoraAPI.listBuildings(params), o);

export const useUnitTypes = (params?: InventoryParams, o?: Opts) =>
  useRead(['unit-types', params], () => constructoraAPI.listUnitTypes(params), o);

/**
 * `keepPrevious`: la lista con búsqueda y filtros no se cambia por «Cargando…» en cada cambio. No se
 * usa en consultas por unidad: ahí mostrar la venta de la unidad anterior sería un dato equivocado.
 */
export const useSales = (params?: SalesListParams, o?: Opts & { keepPrevious?: boolean }) =>
  useRead(['sales', params], () => constructoraAPI.listSales(params), o, o?.keepPrevious ? { placeholderData: keepPreviousData } : {});

export const useSale = (id: string | undefined, o?: Opts) =>
  useRead(['sale', id], () => constructoraAPI.getSale(id as string), { enabled: !!id && o?.enabled !== false });

export const useUnit = (id: string | undefined | null, o?: Opts) =>
  useRead(['unit', id], () => constructoraAPI.getUnit(id as string), { enabled: !!id && o?.enabled !== false });

/** Pagos de una venta (para confirmar depósitos desde «Separadas por confirmar»). */
export const useSalePayments = (saleId: string | undefined, o?: Opts) =>
  useRead(['sale-payments', saleId], () => constructoraAPI.listPayments(saleId as string), {
    enabled: !!saleId && o?.enabled !== false,
  });

export const useSellers = (o?: Opts) => useRead(['sellers'], () => constructoraAPI.listSellers(), o);

export const useSellerCandidates = (o?: Opts) =>
  useRead(['seller-candidates'], () => constructoraAPI.sellerCandidates(), o);

export const useSaleDrafts = (o?: Opts) => useRead(['sale-drafts'], () => constructoraAPI.listSaleDrafts(), o);

export const useSaleDraft = (id: string | undefined | null, o?: Opts) =>
  useRead(['sale-draft', id], () => constructoraAPI.getSaleDraft(id as string), { enabled: !!id && o?.enabled !== false });

export const useLead = (id: string | undefined | null, o?: Opts) =>
  useRead(['lead', id], () => constructoraAPI.getLead(id as string), { enabled: !!id && o?.enabled !== false });

export const useTodayRate = (date?: string, o?: Opts) => useRead(['today-rate', date ?? 'today'], () => constructoraAPI.todayRate(date), o);

export const useRates = (o?: Opts) => useRead(['rates'], () => constructoraAPI.listRates(), o);

export const useLeads = (params?: LeadsListParams, o?: Opts) =>
  useRead(['leads', params], () => constructoraAPI.listLeads(params), o);

export const useCommissions = (params?: CommissionsParams, o?: Opts) =>
  useRead(['commissions', params], () => constructoraAPI.listCommissions(params), o);

export const useCommissionsSummary = (params?: Parameters<typeof constructoraAPI.commissionsSummary>[0], o?: Opts) =>
  useRead(['commissions-summary', params], () => constructoraAPI.commissionsSummary(params), o);

export const useConstructoraSettings = (o?: Opts) => useRead(['settings'], () => constructoraAPI.getSettings(), o);

/** Reglas del tenant (`settings/rules/`, permiso de ventas): sin ellas no se sabe si la anulación pide código. */
export const useRules = (o?: Opts) => useRead(['rules'], () => constructoraAPI.getRules(), o);

export const useBankAccounts = (params: { active?: boolean } = {}, o?: Opts) =>
  useRead(['bank-accounts', params], () => bankAccountsAPI.list(params), o);

/** Turnos de caja abiertos (el efectivo de un pago entra a uno); un 403 lo explica la pantalla. */
export const useActiveCashSessions = (o?: Opts) =>
  useRead(['active-cash-sessions'], () => cashboxAPI.getActiveSessions({ skipForbiddenRedirect: true }), o);

export const usePlanRevisions = (saleId: string | undefined, o?: Opts) =>
  useRead(['plan-revisions', saleId], () => constructoraAPI.planRevisions(saleId as string), {
    enabled: !!saleId && o?.enabled !== false,
  });

/** Vista previa del reacomodo (el servidor reparte y avisa). Se pide sólo con un cuerpo listo; un 400 no se reintenta. */
export const useReplanPreview = (saleId: string | undefined, body: ReplanBody | null, o?: Opts) =>
  useRead(['replan-preview', saleId, body], () => constructoraAPI.replanPreview(saleId as string, body as ReplanBody), {
    enabled: !!saleId && !!body && o?.enabled !== false,
  }, { retry: false, staleTime: 0 });

export const useSaleNotifications = (saleId: string | undefined, o?: Opts) =>
  useRead(['notifications', saleId], () => constructoraAPI.notifications(saleId as string), {
    enabled: !!saleId && o?.enabled !== false,
  });

/**
 * Mutación del módulo: al terminar bien invalida todo `['constructora']`. Los errores los maneja
 * la pantalla (`constructoraError`); `isPending` sirve para deshabilitar el botón y evitar el doble clic.
 */
export function useConstructoraMutation<TData, TVars = void>(fn: (vars: TVars) => Promise<TData>) {
  const queryClient = useQueryClient();
  return useMutation<TData, unknown, TVars>({
    mutationFn: fn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CONSTRUCTORA_KEY }),
    // La fila ya cambió (otro la anuló o confirmó, la venta se cerró): se vuelve a leer para que los botones se actualicen.
    onError: (err) => {
      const code = (err as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code;
      if (typeof code === 'string' && STALE_CODES.has(code)) void queryClient.invalidateQueries({ queryKey: CONSTRUCTORA_KEY });
    },
  });
}
