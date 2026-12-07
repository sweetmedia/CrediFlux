import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { CONSTRUCTORA_KEY } from '@/hooks/useConstructora';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { constructoraAPI } from '@/lib/api/constructora';
import { planErrorMessage, previewBody, type WizardState } from '@/lib/constructora/sale-wizard';
import type { PlanPreviewBody } from '@/types/constructora';

/**
 * Vista previa del plan automático: pide `plan-preview/` 400 ms después del último cambio.
 * `settled` es false mientras lo tecleado no se ha pedido o la respuesta no llega: quien avanza de
 * paso espera a que sea true, para no confirmar un plan distinto del que se ve.
 */
export function usePlanPreview(state: WizardState, enabled: boolean) {
  const body = useMemo<PlanPreviewBody | null>(
    () => (state.lines ? null : previewBody(state)),
    // El cuerpo sólo depende de la unidad y de lo tecleado en el plan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.unit, state.plan, state.lines],
  );
  const key = body ? JSON.stringify(body) : '';
  const debounced = useDebouncedValue(key, 400);
  const query = useQuery({
    queryKey: [...CONSTRUCTORA_KEY, 'plan-preview', debounced],
    queryFn: () => constructoraAPI.planPreview(JSON.parse(debounced) as PlanPreviewBody),
    enabled: enabled && !!debounced,
    retry: false,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
  const settled = !!key && key === debounced && !query.isFetching;
  return {
    preview: query.error ? undefined : query.data,
    error: query.error && key === debounced ? (planErrorMessage(query.error) ?? 'No se pudo calcular el plan.') : null,
    settled,
    loading: !!key && !settled && !query.error,
  };
}
