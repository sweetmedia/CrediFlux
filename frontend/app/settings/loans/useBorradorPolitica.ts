import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { tenantsAPI, type Tenant, type TenantUpdateData } from '@/lib/api/tenants';
import { apiFieldErrors } from '@/lib/api/errors';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';

/**
 * Lo que editan las siete secciones de «Políticas de préstamos». Los números
 * viajan como texto tal como se escriben («2.5»); vacío = sin valor (`null`).
 */
export interface Politica {
  // 01 Valores por defecto
  default_loan_type: string;
  default_payment_frequency: string;
  default_loan_term_months: string;
  default_interest_rate: string;
  // 02 Límites
  min_loan_amount: string;
  max_loan_amount: string;
  min_loan_term_months: string;
  max_loan_term_months: string;
  min_interest_rate: string;
  max_interest_rate: string;
  max_active_loans_per_customer: string;
  // 03 Mora
  late_fee_type: string;
  late_fee_fixed_amount: string;
  late_fee_percentage: string;
  grace_period_days: string;
  late_fee_frequency: string;
  // 04 Requisitos
  require_guarantor: boolean;
  guarantor_required_above: string;
  require_collateral_default: boolean;
  collateral_required_above: string;
  require_credit_score: boolean;
  minimum_credit_score: string;
  require_proof_of_income: boolean;
  require_proof_of_address: boolean;
  require_bank_statement: boolean;
  require_employment_letter: boolean;
  // 05 Aprobación y desembolso
  enable_auto_approval: boolean;
  auto_approval_max_amount: string;
  credit_score_for_auto_approval: string;
  enhanced_verification_amount: string;
  require_disbursement_approval: boolean;
  allow_partial_disbursement: boolean;
  // 06 Pagos
  enable_cash_payments: boolean;
  enable_bank_transfer_payments: boolean;
  enable_check_payments: boolean;
  enable_mobile_payments: boolean;
  enable_card_payments: boolean;
  early_payoff_min_installments: string;
  payment_concept_order: string;
  payment_allocation_mode: string;
  payment_excess_mode: string;
  // 07 Recordatorios
  enable_whatsapp_reminders: boolean;
  enable_sms_reminders: boolean;
  enable_email_reminders: boolean;
  reminder_days_before: string;
}

export type CampoPolitica = keyof Politica;
/** Campos de texto (números y opciones); los demás son interruptores. */
export type CampoTexto = { [K in CampoPolitica]: Politica[K] extends string ? K : never }[CampoPolitica];
export interface CampoCambiado {
  campo: CampoPolitica;
  etiqueta: string;
}

type Spec =
  | { tipo: 'num'; etiqueta: string; vacio?: string; obligatorio?: boolean }
  | { tipo: 'opcion'; etiqueta: string; defecto: string; opciones: Record<string, string> }
  | { tipo: 'bool'; etiqueta: string; defecto: boolean };

export const TIPOS_PRESTAMO: Record<string, string> = {
  personal: 'Personal',
  business: 'Empresarial',
  mortgage: 'Hipotecario',
  auto: 'Vehicular',
  student: 'Estudiantil',
};
export const FRECUENCIAS: Record<string, string> = {
  daily: 'Diario',
  weekly: 'Semanal',
  biweekly: 'Quincenal',
  monthly: 'Mensual',
};
export const TIPOS_MORA: Record<string, string> = {
  fixed: 'Monto fijo por cuota vencida',
  percentage: 'Porcentaje de la cuota vencida',
  none: 'Sin mora',
};
export const FRECUENCIAS_MORA: Record<string, string> = {
  one_time: 'Una vez por cuota vencida',
  monthly: 'Cada mes de atraso',
  daily: 'Cada día de atraso',
};

export type Concepto = 'late_fee' | 'interest' | 'principal';
export const ORDEN_POR_DEFECTO: Concepto[] = ['late_fee', 'interest', 'principal'];

/** Orden de conceptos guardado; si falta o no es válido, el de siempre (mora, interés, capital). */
export function ordenDe(valor: string | null | undefined): Concepto[] {
  const partes = (valor ?? '').split(',').map((p) => p.trim()) as Concepto[];
  const valido = partes.length === 3 && ORDEN_POR_DEFECTO.every((c) => partes.includes(c));
  return valido ? partes : ORDEN_POR_DEFECTO;
}

/** `topeVacio`: admite vacío (`null` = sin tope). Si no, el backend lo rechaza y aquí se exige. */
const num = (etiqueta: string, opts: { topeVacio?: boolean; obligatorio?: boolean } = {}): Spec => ({
  tipo: 'num',
  etiqueta,
  vacio: opts.topeVacio ? 'sin tope' : 'vacío',
  obligatorio: opts.obligatorio,
});
const req = { obligatorio: true };
const tope = { topeVacio: true };
const bool = (etiqueta: string, defecto: boolean): Spec => ({ tipo: 'bool', etiqueta, defecto });
const opcion = (etiqueta: string, defecto: string, opciones: Record<string, string>): Spec => ({ tipo: 'opcion', etiqueta, defecto, opciones });

/** En el orden de las secciones: así sale la lista de la barra de guardado. */
const CAMPOS: Record<CampoPolitica, Spec> = {
  default_loan_type: opcion('tipo de préstamo', 'personal', TIPOS_PRESTAMO),
  default_payment_frequency: opcion('frecuencia de pago', 'monthly', FRECUENCIAS),
  default_loan_term_months: num('plazo por defecto', req),
  default_interest_rate: num('tasa por defecto', req),
  min_loan_amount: num('monto mínimo', req),
  max_loan_amount: num('monto máximo', tope),
  min_loan_term_months: num('plazo mínimo', req),
  max_loan_term_months: num('plazo máximo', req),
  min_interest_rate: num('tasa mínima', tope),
  max_interest_rate: num('tasa máxima', tope),
  max_active_loans_per_customer: num('préstamos activos por cliente', req),
  late_fee_type: opcion('tipo de cargo', 'percentage', TIPOS_MORA),
  late_fee_fixed_amount: num('monto de mora', req),
  late_fee_percentage: num('porcentaje de mora', req),
  grace_period_days: num('días de gracia', req),
  late_fee_frequency: opcion('cuándo se aplica la mora', 'monthly', FRECUENCIAS_MORA),
  require_guarantor: bool('garante obligatorio', false),
  guarantor_required_above: num('garante desde'),
  require_collateral_default: bool('garantía obligatoria', false),
  collateral_required_above: num('garantía desde'),
  require_credit_score: bool('score obligatorio', false),
  minimum_credit_score: num('score mínimo', req),
  require_proof_of_income: bool('comprobante de ingresos', true),
  require_proof_of_address: bool('comprobante de dirección', false),
  require_bank_statement: bool('estado de cuenta bancario', false),
  require_employment_letter: bool('carta de trabajo', false),
  enable_auto_approval: bool('aprobación automática', false),
  auto_approval_max_amount: num('aprobación automática hasta'),
  credit_score_for_auto_approval: num('score para aprobación automática'),
  enhanced_verification_amount: num('verificación adicional desde'),
  require_disbursement_approval: bool('aprobación del desembolso', true),
  allow_partial_disbursement: bool('desembolso parcial', false),
  enable_cash_payments: bool('pago en efectivo', true),
  enable_bank_transfer_payments: bool('pago por transferencia', true),
  enable_check_payments: bool('pago con cheque', true),
  enable_mobile_payments: bool('pago móvil', false),
  enable_card_payments: bool('pago con tarjeta', false),
  early_payoff_min_installments: num('cuotas mínimas al saldar'),
  payment_concept_order: opcion('reparto de pagos', ORDEN_POR_DEFECTO.join(','), {}),
  payment_allocation_mode: opcion('reparto de pagos', 'por_cuota', {}),
  payment_excess_mode: opcion('sobrante de un pago', 'abono_ultimas', {}),
  enable_whatsapp_reminders: bool('recordatorio por whatsapp', true),
  enable_sms_reminders: bool('recordatorio por sms', false),
  enable_email_reminders: bool('recordatorio por correo', true),
  reminder_days_before: num('días antes del vencimiento', req),
};

const LLAVES = Object.keys(CAMPOS) as CampoPolitica[];

export const ETIQUETAS = Object.fromEntries(LLAVES.map((k) => [k, CAMPOS[k].etiqueta])) as Record<CampoPolitica, string>;

export const METODOS_PAGO = [
  'enable_cash_payments',
  'enable_bank_transfer_payments',
  'enable_check_payments',
  'enable_mobile_payments',
  'enable_card_payments',
] as const;
const esMetodo = (k: CampoPolitica) => (METODOS_PAGO as readonly CampoPolitica[]).includes(k);
export const METODOS_ERROR = 'metodos_pago';
export const SIN_METODOS_ERROR = 'Debe quedar al menos un método.';
export const MINIMO_SALDAR_ERROR = 'Entre 0 y 60 cuotas.';

const vacio = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/** Igualdad de borrador: números como decimales («2.5» = «2.50») y vacío = `null`. */
export function iguales(a: unknown, b: unknown): boolean {
  if (vacio(a) || vacio(b)) return vacio(a) && vacio(b);
  if (typeof a === 'boolean' || typeof b === 'boolean') return a === b;
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb)) return na === nb;
  return String(a) === String(b);
}

function normalizar(t: Partial<Tenant>): Politica {
  const datos = t as Record<string, unknown>;
  const p = {} as Record<CampoPolitica, string | boolean>;
  for (const k of LLAVES) {
    const spec = CAMPOS[k];
    const v = datos[k];
    if (spec.tipo === 'bool') p[k] = typeof v === 'boolean' ? v : spec.defecto;
    else if (spec.tipo === 'opcion') p[k] = typeof v === 'string' && v ? v : spec.defecto;
    else p[k] = vacio(v) ? '' : String(v);
  }
  p.payment_concept_order = ordenDe(p.payment_concept_order as string).join(',');
  if (p.payment_allocation_mode !== 'por_concepto') p.payment_allocation_mode = 'por_cuota';
  if (p.payment_excess_mode !== 'adelantar_cuotas') p.payment_excess_mode = 'abono_ultimas';
  return p as unknown as Politica;
}

function aApi(k: CampoPolitica, v: Politica[CampoPolitica]): unknown {
  if (CAMPOS[k].tipo !== 'num') return v;
  return vacio(v) ? null : Number(v);
}

function validar(p: Politica, campos: CampoPolitica[]): Record<string, string> {
  const errores: Record<string, string> = {};
  for (const k of campos) {
    const spec = CAMPOS[k];
    if (spec.tipo !== 'num') continue;
    if (vacio(p[k])) {
      if (spec.obligatorio) errores[k] = 'Obligatorio.';
      continue;
    }
    const n = Number(p[k]);
    if (Number.isNaN(n) || n < 0) errores[k] = 'Escribe un número válido.';
  }
  if (campos.includes('early_payoff_min_installments')) {
    const n = Number(p.early_payoff_min_installments);
    if (vacio(p.early_payoff_min_installments) || !Number.isInteger(n) || n < 0 || n > 60) {
      errores.early_payoff_min_installments = MINIMO_SALDAR_ERROR;
    }
  }
  if (campos.some(esMetodo) && !METODOS_PAGO.some((k) => p[k])) {
    errores[METODOS_ERROR] = SIN_METODOS_ERROR;
  }
  return errores;
}

export const CLAVE_POLITICA = ['tenant-settings'] as const;

export function useBorradorPolitica() {
  const can = useCan();
  const soloLectura = !can('settings.edit');
  const qc = useQueryClient();
  const { refreshTenant } = useAuth();

  const consulta = useQuery({
    queryKey: CLAVE_POLITICA,
    queryFn: () => tenantsAPI.getSettings(),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const original = useMemo(() => (consulta.data ? normalizar(consulta.data) : null), [consulta.data]);

  // El borrador arranca de lo cargado y vuelve a ello cada vez que llega una versión nueva (p. ej. tras guardar).
  const [base, setBase] = useState<Politica | null>(original);
  const [borrador, setBorrador] = useState<Politica | null>(original);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [resumenError, setResumenError] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [guardando, setGuardando] = useState(false);
  if (base !== original) {
    setBase(original);
    setBorrador(original);
  }

  const set = useCallback(
    <K extends CampoPolitica>(k: K, v: Politica[K]) => {
      if (soloLectura) return;
      // Al cambiar el tipo de mora, lo que deja de verse vuelve a lo guardado: no queda un cambio invisible.
      const ocultos: CampoPolitica[] =
        k === 'late_fee_type' && original
          ? v === 'none'
            ? ['late_fee_fixed_amount', 'late_fee_percentage', 'grace_period_days', 'late_fee_frequency']
            : [v === 'fixed' ? 'late_fee_percentage' : 'late_fee_fixed_amount']
          : [];
      setBorrador((b) => {
        if (!b) return b;
        const siguiente = { ...b, [k]: v } as Politica;
        for (const o of ocultos) (siguiente as unknown as Record<string, unknown>)[o] = original![o];
        return siguiente;
      });
      setErrores((e) => {
        const quitar = [k as string, ...ocultos, ...(esMetodo(k) ? [METODOS_ERROR] : [])].filter((x) => x in e);
        if (!quitar.length) return e;
        const resto = { ...e };
        for (const x of quitar) delete resto[x];
        return resto;
      });
    },
    [soloLectura, original],
  );

  const cambios = useMemo<CampoCambiado[]>(() => {
    if (!borrador || !original) return [];
    return LLAVES.filter((k) => !iguales(borrador[k], original[k])).map((campo) => ({ campo, etiqueta: ETIQUETAS[campo] }));
  }, [borrador, original]);

  const antes = useCallback(
    (k: CampoPolitica): string | null => {
      if (!original || !borrador || iguales(borrador[k], original[k])) return null;
      const spec = CAMPOS[k];
      const v = original[k];
      if (spec.tipo === 'bool') return v ? 'Sí' : 'No';
      if (spec.tipo === 'opcion') return spec.opciones[v as string] ?? String(v);
      return vacio(v) ? (spec.vacio ?? 'vacío') : String(v);
    },
    [original, borrador],
  );

  const descartar = useCallback(() => {
    setBorrador(original);
    setErrores({});
    setResumenError(null);
    setError(null);
  }, [original]);

  const guardar = useCallback(async () => {
    if (soloLectura || !borrador || !cambios.length) return;
    const campos = cambios.map((c) => c.campo);
    const invalidos = validar(borrador, campos);
    if (Object.keys(invalidos).length) {
      setErrores(invalidos);
      setResumenError('Revisa los campos marcados.');
      return;
    }
    const cuerpo = Object.fromEntries(campos.map((k) => [k, aApi(k, borrador[k])]));
    setGuardando(true);
    setError(null);
    setResumenError(null);
    try {
      const res = await tenantsAPI.updateSettings(cuerpo as TenantUpdateData);
      setErrores({});
      if (res?.tenant) qc.setQueryData(CLAVE_POLITICA, res.tenant);
      else {
        qc.setQueryData<Tenant>(CLAVE_POLITICA, (prev) => ({ ...(prev as Tenant), ...(cuerpo as Partial<Tenant>) }));
        void qc.invalidateQueries({ queryKey: CLAVE_POLITICA });
      }
      void qc.invalidateQueries({ queryKey: ['settings-summary'] });
      void refreshTenant?.();
    } catch (e) {
      const r = apiFieldErrors(e, ETIQUETAS);
      setError(e);
      setErrores(r.fields);
      setResumenError(r.summary);
    } finally {
      setGuardando(false);
    }
  }, [soloLectura, borrador, cambios, qc, refreshTenant]);

  return {
    original,
    borrador,
    set,
    cambios,
    antes,
    guardar,
    descartar,
    guardando,
    error,
    errores,
    resumenError,
    soloLectura,
    /** Moneda por defecto de la financiera (el selector llega con Task 9). */
    moneda: consulta.data?.default_currency || 'DOP',
    cargando: consulta.isLoading,
    errorCarga: consulta.error,
    recargar: consulta.refetch,
  };
}

export type BorradorPolitica = ReturnType<typeof useBorradorPolitica>;

/** Lo que recibe cada sección. */
export interface SeccionProps {
  borrador: Politica;
  set: BorradorPolitica['set'];
  antes: BorradorPolitica['antes'];
  soloLectura: boolean;
  errores: Record<string, string>;
  moneda: string;
}
