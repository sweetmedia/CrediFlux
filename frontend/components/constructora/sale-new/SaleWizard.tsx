import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { StepCustomer, type LeadInfo } from '@/components/constructora/sale-new/StepCustomer';
import { StepPlan } from '@/components/constructora/sale-new/StepPlan';
import { StepReview } from '@/components/constructora/sale-new/StepReview';
import { StepUnit } from '@/components/constructora/sale-new/StepUnit';
import { usePlanPreview } from '@/components/constructora/sale-new/usePlanPreview';
import { CONSTRUCTORA_KEY, useConstructoraMutation, useProject, useProjectUnits, useSellers } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { openPdf } from '@/lib/api/download';
import { fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { constructoraError } from '@/lib/constructora/errors';
import { formatMoneyIn } from '@/lib/constructora/money';
import { useRouter } from '@/lib/navigation';
import {
  draftBody, initialAmount, planBalance, planErrorMessage, planTotals, saleBody, type WizardState, type WizardStep,
} from '@/lib/constructora/sale-wizard';
import type { SaleDetail } from '@/types/constructora';

const STEPS: { id: WizardStep; label: string }[] = [
  { id: 1, label: 'Cliente' },
  { id: 2, label: 'Unidad' },
  { id: 3, label: 'Plan de pagos' },
  { id: 4, label: 'Revisar y confirmar' },
];

/** Campos del 400 de `POST sales/` que pertenecen al paso 1. */
const STEP_ONE_FIELDS = ['customer', 'co_buyer', 'seller'];

function bodyKeys(err: unknown): string[] {
  const data = (err as { response?: { data?: unknown } } | null)?.response?.data;
  return data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data) : [];
}

interface SaleWizardProps {
  initial: WizardState;
  /** Borrador del que se reabrió el asistente (se actualiza al guardar y se borra al confirmar). */
  draftId: string | null;
  lead?: LeadInfo | null;
  /** Aviso del paso 2 (la unidad del borrador ya no está disponible). */
  notice?: string | null;
  /** Avisos que se ven en cualquier paso (lo que se quitó del borrador, un permiso que falta). */
  warnings?: string[];
}

/**
 * Asistente de 4 pasos. Todo su estado es `WizardState`: «Guardar borrador» lo manda tal cual a
 * `sale-drafts/` (crea la primera vez, luego actualiza) y reabrirlo lo deja donde estaba.
 */
export function SaleWizard({ initial, draftId: initialDraftId, lead, notice: initialNotice = null, warnings: initialWarnings = [] }: SaleWizardProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [state, setState] = useState(initial);
  const [draftId, setDraftId] = useState(initialDraftId);
  const [notice, setNotice] = useState(initialNotice);
  const [openPromise, setOpenPromise] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [step1Error, setStep1Error] = useState<{ message: string; fields: Record<string, string | undefined> } | null>(null);
  const [warnings, setWarnings] = useState(initialWarnings);
  // Desde que la venta se crea hasta que se navega no se puede tocar nada (ni crear un borrador huérfano).
  const [finishing, setFinishing] = useState(false);
  const submitting = useRef(false);

  const projectQ = useProject(state.project || undefined);
  const unitsQ = useProjectUnits(state.project || undefined);
  const sellersQ = useSellers();
  const planned = usePlanPreview(state, state.step >= 3 && !!state.unit);
  const totals = planTotals(state, planned.preview);
  const currency = projectQ.data?.currency ?? 'DOP';
  const listPrice = unitsQ.data?.find((u) => u.id === state.unit)?.list_price;

  // Un vendedor guardado que ya no está activo se quita (el selector no lo ofrece y diría «Yo»).
  const activeSellers = sellersQ.data?.filter((s) => s.is_active);
  const staleSeller = state.seller !== null && !!activeSellers && !activeSellers.some((s) => s.id === state.seller);
  useEffect(() => {
    if (!staleSeller) return;
    setState((s) => ({ ...s, seller: null }));
    setWarnings((w) => [...w, 'El vendedor del borrador ya no está activo; elige otro.']);
  }, [staleSeller]);

  const patch = (change: Partial<WizardState>) => {
    setState((s) => ({ ...s, ...change }));
    if ('customer' in change || 'coBuyer' in change || 'seller' in change) setStep1Error(null);
    if ('plan' in change || 'lines' in change) setPlanError(null);
    if ('unit' in change) setNotice(null);
  };

  const balance = state.lines ? planBalance(state.lines, initialAmount(state.plan.price, state.plan.pct)) : null;
  const canNext: Record<WizardStep, boolean> = {
    1: !!state.customer,
    2: !!state.unit,
    3: balance ? balance.isBalanced : planned.settled && !!planned.preview,
    4: false,
  };

  const saveDraft = useConstructoraMutation((s: WizardState) =>
    draftId ? constructoraAPI.updateSaleDraft(draftId, draftBody(s)) : constructoraAPI.createSaleDraft(draftBody(s)),
  );
  const create = useConstructoraMutation((vars: { state: WizardState; draftId: string | null }) => {
    const body = saleBody(vars.state, vars.draftId);
    if (!body) return Promise.reject(new Error('Faltan datos de la venta.'));
    return constructoraAPI.createSale(body);
  });

  function save() {
    if (finishing) return;
    saveDraft.mutate(state, {
      onSuccess: (draft) => { setDraftId(draft.id); toast.success('Borrador guardado'); },
      onError: (err) => toast.error(constructoraError(err, 'No se pudo guardar el borrador.')),
    });
  }

  async function finish(sale: SaleDetail) {
    if (openPromise) {
      try {
        await openPdf(constructoraAPI.promisePdfUrl(sale.id));
      } catch (err) {
        toast.error(constructoraError(err, 'La venta se creó, pero no se pudo abrir la promesa de compraventa.'));
      }
    }
    toast.success(`Venta ${sale.number} creada`);
    router.push(`/constructora/sales/${sale.id}`);
  }

  function confirm() {
    if (submitting.current || create.isPending || saveDraft.isPending) return;
    submitting.current = true;
    setSubmitError(null);
    create.mutate({ state, draftId }, {
      onSuccess: (sale) => { setFinishing(true); void finish(sale); },
      onError: (err) => {
        submitting.current = false;
        const message = planErrorMessage(err) ?? constructoraError(err, 'No se pudo crear la venta.');
        const keys = bodyKeys(err);
        if (keys.includes('plan')) {
          setPlanError(message);
          patch({ step: 3 });
        } else if (keys.some((k) => STEP_ONE_FIELDS.includes(k))) {
          setStep1Error({ message, fields: fieldErrorsFrom(err, ['customer', 'co_buyer', 'seller']) });
          patch({ step: 1 });
        } else if (/unidad/i.test(message)) {
          // La unidad se tomó entre tanto: se vuelve a pedir su estado y se elige otra.
          void queryClient.invalidateQueries({ queryKey: CONSTRUCTORA_KEY });
          patch({ step: 2, unit: null, unitLabel: '' });
          setNotice(message);
        } else {
          setSubmitError(message);
        }
      },
    });
  }

  const back = () => state.step > 1 && patch({ step: (state.step - 1) as WizardStep });
  const next = () => state.step < 4 && patch({ step: (state.step + 1) as WizardStep });
  const sellerName =
    state.seller === null ? 'Tú (quien registra la venta)' : (sellersQ.data?.find((s) => s.id === state.seller)?.name ?? 'Vendedor elegido');

  return (
    <div>
      <nav className="cf-steps flex-wrap py-6" aria-label="Pasos">
        {STEPS.map((step, i) => (
          <span key={step.id} className="contents">
            <span
              className={`cf-step${state.step === step.id ? ' active' : ''}${state.step > step.id ? ' completed' : ''}`}
              aria-current={state.step === step.id ? 'step' : undefined}
            >
              <span className="cf-step__dot">{step.id}</span>
              <span className="cf-step__label">{step.label}</span>
            </span>
            {i < STEPS.length - 1 && <span className={`cf-step__line${state.step > step.id ? ' completed' : ''}`} />}
          </span>
        ))}
      </nav>

      {warnings.map((w) => (
        <Alert key={w} className="mb-4" role="status"><AlertDescription>{w}</AlertDescription></Alert>
      ))}

      <div className="border-t border-forest-900/[0.08] pt-8">
        {state.step === 1 && <StepCustomer state={state} onChange={patch} lead={lead} error={step1Error} />}
        {state.step === 2 && <StepUnit state={state} onChange={patch} notice={notice} />}
        {state.step === 3 && (
          <StepPlan
            state={state}
            onChange={patch}
            currency={currency}
            preview={planned.preview}
            error={planError ?? planned.error}
            loading={planned.loading}
            totals={totals}
            listPrice={listPrice ? formatMoneyIn(listPrice, currency) : null}
          />
        )}
        {state.step === 4 && (
          <StepReview
            state={state}
            totals={totals}
            currency={currency}
            projectName={projectQ.data?.name ?? ''}
            sellerName={sellerName}
            openPromise={openPromise}
            onOpenPromise={setOpenPromise}
            error={submitError}
          />
        )}
      </div>

      <div className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-forest-900/[0.08] pt-6">
        <div className="flex gap-3">
          {state.step > 1 && <button type="button" className="cf-btn cf-btn--ghost" onClick={back} disabled={create.isPending || finishing}>Atrás</button>}
          <button type="button" className="cf-btn cf-btn--secondary" onClick={save} disabled={saveDraft.isPending || create.isPending || finishing}>
            {saveDraft.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Guardar borrador
          </button>
        </div>
        {state.step < 4 ? (
          <button type="button" className="cf-btn cf-btn--primary" onClick={next} disabled={!canNext[state.step]}>
            {['', 'Siguiente · unidad', 'Siguiente · plan de pagos', 'Siguiente · revisar'][state.step]}
          </button>
        ) : (
          <button type="button" className="cf-btn cf-btn--primary" onClick={confirm} disabled={create.isPending || finishing || saveDraft.isPending || !totals || !state.customer}>
            {create.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Confirmar venta
          </button>
        )}
      </div>
    </div>
  );
}
