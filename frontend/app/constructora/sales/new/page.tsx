import { useMemo } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { SaleWizard } from '@/components/constructora/sale-new/SaleWizard';
import type { LeadInfo } from '@/components/constructora/sale-new/StepCustomer';
import { useLead, useProject, useSaleDraft, useUnit } from '@/hooks/useConstructora';
import { constructoraError } from '@/lib/constructora/errors';
import {
  EMPTY_PLAN, initialState, planDefaults, restoreState, type WizardState,
} from '@/lib/constructora/sale-wizard';
import { useSearchParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';

/**
 * Arranque del asistente según la URL: `?draft=<id>` lo reabre donde quedó, `?unit=<id>` salta al
 * paso 1 con la unidad puesta, `?lead=<id>` precarga lo del prospecto y `?project=<id>` deja
 * el proyecto elegido. Espera a tener lo que pidió antes de montar el asistente, que guarda su propio estado.
 */
function NewSaleLoader() {
  const params = useSearchParams();
  const draftId = params.get('draft');
  const unitParam = params.get('unit');
  const projectParam = params.get('project');
  const leadParam = params.get('lead');

  const draftQ = useSaleDraft(draftId);
  const restored = useMemo(() => (draftQ.data ? restoreState(draftQ.data.data) : null), [draftQ.data]);
  const leadId = draftId ? (draftQ.data?.lead ?? null) : leadParam;
  const leadQ = useLead(leadId);
  const unitId = draftId ? (restored?.unit ?? null) : (unitParam ?? leadQ.data?.unit ?? null);
  const unitQ = useUnit(unitId);
  const projectQ = useProject(!draftId ? unitQ.data?.project : undefined);

  if (draftId && draftQ.error) {
    return (
      <Alert variant="destructive" role="alert">
        <AlertDescription>
          {constructoraError(draftQ.error, 'No se pudo abrir el borrador.')}{' '}
          <Link href="/constructora/sales" className="underline">Volver a ventas</Link>
        </AlertDescription>
      </Alert>
    );
  }
  const waiting =
    (!!draftId && draftQ.isLoading) ||
    (!!leadId && leadQ.isLoading) ||
    (!!unitId && (unitQ.isLoading || (!draftId && !!unitQ.data && projectQ.isLoading))) ||
    (!!leadParam && !draftId && leadQ.isLoading);
  if (waiting) return <p role="status" aria-busy="true">Cargando…</p>;

  let state: WizardState = initialState({ project: projectParam ?? '', lead: leadId });
  let notice: string | null = null;
  let lead: LeadInfo | null = null;
  const unit = unitQ.data;
  const available = unit?.status === 'disponible';

  if (restored) {
    state = restored;
    if (state.unit && !available) {
      notice = `La unidad ${state.unitLabel || ''} ya no está disponible. Elige otra para seguir con este borrador.`.replace('  ', ' ');
      state = { ...state, step: 2, unit: null, unitLabel: '', plan: { ...EMPTY_PLAN }, lines: null, entrega: null };
    }
  } else {
    if (leadQ.data) state = { ...state, project: leadQ.data.project };
    if (unitId && unit) {
      state = { ...state, project: unit.project };
      if (available) {
        state = { ...state, unit: unit.id, unitLabel: `${unit.building_name} · ${unit.number}`, plan: planDefaults(unit, projectQ.data) };
      } else {
        notice = `La unidad ${unit.number} no está disponible (${unit.status}). Elige otra.`;
      }
    } else if (unitId && unitQ.error) {
      notice = 'No se encontró la unidad pedida. Elige otra.';
    }
  }
  if (leadQ.data) {
    lead = {
      name: leadQ.data.name,
      phone: leadQ.data.phone,
      unit: leadQ.data.unit_label ? `${leadQ.data.project_name} · ${leadQ.data.unit_label}` : '',
    };
  }

  return <SaleWizard initial={state} draftId={draftQ.data?.id ?? null} lead={lead} notice={notice} />;
}

export default function NewSalePage() {
  return (
    <ConstructoraPage
      permission="constructora.sales.create"
      eyebrow="Constructora — venta de una unidad sobre plano"
      title="Nueva venta"
      description="Cliente, unidad y plan de pagos del inicial. Sin interés ni mora: el precio de venta es lo que el cliente paga, repartido en el tiempo."
    >
      <Link href="/constructora/sales" className="mb-2 inline-flex text-[13px] text-sage-600 hover:text-forest-900">‹ Ventas</Link>
      <NewSaleLoader />
    </ConstructoraPage>
  );
}
