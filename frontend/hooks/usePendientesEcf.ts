/**
 * Contador de comprobantes e-CF que piden atención (con problemas + cobros sin comprobante)
 * para el menú. Se pide cada 5 minutos y solo con permiso de facturación.
 */
import { useQuery } from '@tanstack/react-query';
import { billingAPI } from '@/lib/api/billing';
import { useCan } from '@/lib/permissions';

/** Prefijo común: invalidarlo refresca la vista de pendientes y el contador. */
export const PENDIENTES_ECF_KEY = ['billing', 'pendientes'] as const;
export const PENDIENTES_ECF_CONTADOR_KEY = [...PENDIENTES_ECF_KEY, 'contador'] as const;

const CINCO_MINUTOS = 5 * 60 * 1000;

export function usePendientesEcfContador(): number {
  const can = useCan();
  const { data } = useQuery({
    queryKey: PENDIENTES_ECF_CONTADOR_KEY,
    enabled: can('billing.view'),
    refetchInterval: CINCO_MINUTOS,
    staleTime: CINCO_MINUTOS,
    queryFn: () => billingAPI.getPendientesContador(),
  });
  return data?.total ?? 0;
}

/** Etiqueta accesible del contador: «3 comprobantes con problemas». */
export function etiquetaPendientes(n: number): string {
  return n === 1 ? '1 comprobante con problemas' : `${n} comprobantes con problemas`;
}
