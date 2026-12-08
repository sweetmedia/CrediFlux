import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { tenantsAPI, type Tenant, type TenantUpdateData } from '@/lib/api/tenants';
import { apiFieldErrors } from '@/lib/api/errors';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';
import { simboloMoneda } from '@/lib/utils/currency';
import { CLAVE_FINANCIERA } from '../useBorradorFinanciera';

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
  default_currency: string;
  allow_multiple_currencies: boolean;
  supported_currencies: string[];
  default_grace_period_days: string;
  /** Montos de las monedas que no son la de por defecto (las de por defecto van en sus campos). */
  currency_limits: Record<string, MontosMoneda>;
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

/** Montos de la política que se definen por moneda (como `CAMPOS_MONTO_POR_MONEDA` del backend). */
export const CAMPOS_MONTO = [
  'min_loan_amount',
  'max_loan_amount',
  'guarantor_required_above',
  'collateral_required_above',
  'auto_approval_max_amount',
  'enhanced_verification_amount',
  'late_fee_fixed_amount',
] as const;
export type CampoMonto = (typeof CAMPOS_MONTO)[number];
export type MontosMoneda = Record<CampoMonto, string>;
const esMonto = (k: string): k is CampoMonto => (CAMPOS_MONTO as readonly string[]).includes(k);

/** Campos de la barra y del «Antes:» (`currency_limits` se compara moneda por moneda). */
export type CampoPolitica = Exclude<keyof Politica, 'currency_limits'>;
/** Campos de texto (números y opciones). */
export type CampoTexto = { [K in CampoPolitica]: Politica[K] extends string ? K : never }[CampoPolitica];
/** Interruptores y casillas. */
export type CampoBool = { [K in CampoPolitica]: Politica[K] extends boolean ? K : never }[CampoPolitica];
export interface CampoCambiado {
  campo: CampoPolitica;
  etiqueta: string;
  /** Sólo en los montos de una moneda que no es la de por defecto. */
  moneda?: string;
}

type Spec =
  | { tipo: 'num'; etiqueta: string; vacio?: string; obligatorio?: boolean }
  | { tipo: 'opcion'; etiqueta: string; defecto: string; opciones: Record<string, string> }
  | { tipo: 'bool'; etiqueta: string; defecto: boolean }
  | { tipo: 'lista'; etiqueta: string };

/** Monedas que puede usar una financiera, en el orden en que se ofrecen. */
export const MONEDAS: Record<string, string> = {
  DOP: 'Peso dominicano (RD$)',
  USD: 'Dólar estadounidense (US$)',
  EUR: 'Euro (€)',
  GBP: 'Libra esterlina (£)',
};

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
  default_currency: opcion('moneda por defecto', 'DOP', MONEDAS),
  allow_multiple_currencies: bool('préstamos en otras monedas', false),
  supported_currencies: { tipo: 'lista', etiqueta: 'otras monedas' },
  default_grace_period_days: num('gracia antes del primer pago', req),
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
export const GRACIA_PRIMER_PAGO_ERROR = 'Entre 0 y 90 días.';

/** Llave de error de un monto de otra moneda: `max_loan_amount@USD`. */
export const llaveMonto = (campo: CampoMonto, moneda: string) => `${campo}@${moneda}`;

const MONTOS_VACIOS = Object.fromEntries(CAMPOS_MONTO.map((k) => [k, ''])) as MontosMoneda;

/** Monedas admitidas: la de por defecto primero y, si se permiten otras, las marcadas. */
export function monedasAdmitidas(p: Pick<Politica, 'default_currency' | 'allow_multiple_currencies' | 'supported_currencies'>): string[] {
  const otras = p.allow_multiple_currencies ? Object.keys(MONEDAS).filter((c) => c !== p.default_currency && p.supported_currencies.includes(c)) : [];
  return [p.default_currency, ...otras];
}

/** Montos por moneda: la de por defecto (sus campos) y las demás (`currency_limits`). */
function montosPorMoneda(p: Politica): Record<string, MontosMoneda> {
  const propios = Object.fromEntries(CAMPOS_MONTO.map((k) => [k, p[k]])) as MontosMoneda;
  return { ...p.currency_limits, [p.default_currency]: propios };
}

/** Código de la moneda cuyo símbolo trae un mensaje del backend («… en US$.»). */
function monedaDeMensaje(mensaje: string): string | null {
  const m = /Falta el monto de mora en (.+?)\.?$/.exec(mensaje.trim());
  if (!m) return null;
  return Object.keys(MONEDAS).find((c) => simboloMoneda(c) === m[1]) ?? null;
}

const vacio = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/** Igualdad de borrador: números como decimales («2.5» = «2.50») y vacío = `null`. */
export function iguales(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    const ordenar = (v: unknown) => (Array.isArray(v) ? [...v].map(String).sort().join(',') : '');
    return ordenar(a) === ordenar(b);
  }
  if (vacio(a) || vacio(b)) return vacio(a) && vacio(b);
  if (typeof a === 'boolean' || typeof b === 'boolean') return a === b;
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb)) return na === nb;
  return String(a) === String(b);
}

function normalizar(t: Partial<Tenant>): Politica {
  const datos = t as Record<string, unknown>;
  const p = {} as Record<keyof Politica, unknown>;
  for (const k of LLAVES) {
    const spec = CAMPOS[k];
    const v = datos[k];
    if (spec.tipo === 'bool') p[k] = typeof v === 'boolean' ? v : spec.defecto;
    else if (spec.tipo === 'opcion') p[k] = typeof v === 'string' && v ? v : spec.defecto;
    else if (spec.tipo === 'lista') p[k] = Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string') : [];
    else p[k] = vacio(v) ? '' : String(v);
  }
  if (!Object.hasOwn(MONEDAS, String(p.default_currency))) p.default_currency = 'DOP';
  const limites = (datos.currency_limits && typeof datos.currency_limits === 'object' ? datos.currency_limits : {}) as Record<string, Record<string, unknown> | null>;
  p.currency_limits = Object.fromEntries(
    Object.entries(limites)
      .filter(([c, e]) => c !== p.default_currency && e && typeof e === 'object')
      .map(([c, e]) => [c, Object.fromEntries(CAMPOS_MONTO.map((k) => [k, vacio(e![k]) ? '' : String(e![k])])) as MontosMoneda]),
  );
  p.payment_concept_order = ordenDe(p.payment_concept_order as string).join(',');
  if (p.payment_allocation_mode !== 'por_concepto') p.payment_allocation_mode = 'por_cuota';
  if (p.payment_excess_mode !== 'adelantar_cuotas') p.payment_excess_mode = 'abono_ultimas';
  return p as unknown as Politica;
}

function aApi(k: CampoPolitica, v: Politica[CampoPolitica]): unknown {
  if (CAMPOS[k].tipo !== 'num') return v;
  return vacio(v) ? null : Number(v);
}

/** Entrada completa de `currency_limits` para el PATCH: texto con 2 decimales o `null`. */
function entradaApi(e: MontosMoneda | undefined): Record<CampoMonto, string | null> {
  return Object.fromEntries(
    CAMPOS_MONTO.map((k) => {
      const v = e?.[k] ?? '';
      return [k, vacio(v) || Number.isNaN(Number(v)) ? null : Number(v).toFixed(2)];
    }),
  ) as Record<CampoMonto, string | null>;
}

function validar(p: Politica, campos: CampoPolitica[], otras: string[]): Record<string, string> {
  const errores: Record<string, string> = {};
  for (const k of campos) {
    const spec = CAMPOS[k];
    if (spec.tipo !== 'num') continue;
    if (vacio(p[k])) {
      // El monto de mora fija sólo se pide si la mora es fija (si no, ni se ve).
      if (spec.obligatorio && !(k === 'late_fee_fixed_amount' && p.late_fee_type !== 'fixed')) errores[k] = 'Obligatorio.';
      continue;
    }
    const n = Number(p[k]);
    if (Number.isNaN(n) || n < 0) errores[k] = 'Escribe un número válido.';
  }
  for (const moneda of otras) {
    for (const k of CAMPOS_MONTO) {
      const v = p.currency_limits[moneda]?.[k] ?? '';
      if (vacio(v)) continue;
      const n = Number(v);
      if (Number.isNaN(n) || n < 0) errores[llaveMonto(k, moneda)] = 'Escribe un número válido.';
    }
  }
  if (campos.includes('default_grace_period_days') && !errores.default_grace_period_days) {
    const n = Number(p.default_grace_period_days);
    if (!Number.isInteger(n) || n < 0 || n > 90) errores.default_grace_period_days = GRACIA_PRIMER_PAGO_ERROR;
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

/** La misma caché que Organización, Apariencia y Canales. */
export const CLAVE_POLITICA = CLAVE_FINANCIERA;

/** Llaves del API para el resumen de errores (los montos por moneda llegan en `currency_limits`). */
const ETIQUETAS_API: Record<string, string> = { ...ETIQUETAS, currency_limits: 'montos por moneda' };

/** Moneda que no es la de por defecto y cuyos montos cambiaron respecto de lo guardado. */
function monedasCambiadas(borrador: Politica, original: Politica): string[] {
  const b = montosPorMoneda(borrador);
  const o = montosPorMoneda(original);
  return Object.keys(MONEDAS).filter(
    (c) => c !== borrador.default_currency && CAMPOS_MONTO.some((k) => !iguales(b[c]?.[k], o[c]?.[k])),
  );
}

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
  /** Moneda del monto de mora que el backend pidió (para poner ahí el segmentado de 03). */
  const [monedaMoraError, setMonedaMoraError] = useState<{ moneda: string } | null>(null);
  if (base !== original) {
    setBase(original);
    setBorrador(original);
  }

  const quitarErrores = useCallback((llaves: string[]) => {
    setErrores((e) => {
      const quitar = llaves.filter((x) => x in e);
      if (!quitar.length) return e;
      const resto = { ...e };
      for (const x of quitar) delete resto[x];
      return resto;
    });
  }, []);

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
        // Sólo si la moneda por defecto es la guardada: si no, lo guardado es de otra moneda.
        for (const o of ocultos) {
          if (esMonto(o) && b.default_currency !== original!.default_currency) continue;
          (siguiente as unknown as Record<string, unknown>)[o] = original![o];
        }
        return siguiente;
      });
      quitarErrores([k as string, ...ocultos, ...(esMetodo(k) ? [METODOS_ERROR] : [])]);
    },
    [soloLectura, original, quitarErrores],
  );

  /** Escribe un monto de `moneda`: en su campo si es la de por defecto, si no en `currency_limits`. */
  const setMonto = useCallback(
    (k: CampoMonto, moneda: string, v: string) => {
      if (soloLectura) return;
      setBorrador((b) => {
        if (!b) return b;
        if (moneda === b.default_currency) return { ...b, [k]: v };
        const entrada = { ...MONTOS_VACIOS, ...b.currency_limits[moneda], [k]: v };
        return { ...b, currency_limits: { ...b.currency_limits, [moneda]: entrada } };
      });
      quitarErrores([k, llaveMonto(k, moneda)]);
    },
    [soloLectura, quitarErrores],
  );

  /**
   * Cambia la moneda por defecto en el borrador: los montos de la vieja pasan a
   * `currency_limits` y los de la nueva (si había) a sus campos, como hace el backend al guardar.
   */
  const setMonedaDefecto = useCallback(
    (nueva: string) => {
      if (soloLectura) return;
      setBorrador((b) => {
        if (!b || nueva === b.default_currency) return b;
        const vieja = b.default_currency;
        const propios = Object.fromEntries(CAMPOS_MONTO.map((k) => [k, b[k]])) as MontosMoneda;
        const { [nueva]: deLaNueva, ...resto } = b.currency_limits;
        return { ...b, ...(deLaNueva ?? MONTOS_VACIOS), default_currency: nueva, currency_limits: { ...resto, [vieja]: propios } };
      });
      quitarErrores(['default_currency', ...CAMPOS_MONTO]);
    },
    [soloLectura, quitarErrores],
  );

  const cambios = useMemo<CampoCambiado[]>(() => {
    if (!borrador || !original) return [];
    const b = montosPorMoneda(borrador);
    const o = montosPorMoneda(original);
    const otras = Object.keys(MONEDAS).filter((c) => c !== borrador.default_currency);
    const lista: CampoCambiado[] = [];
    for (const campo of LLAVES) {
      if (!esMonto(campo)) {
        if (!iguales(borrador[campo], original[campo])) lista.push({ campo, etiqueta: ETIQUETAS[campo] });
        continue;
      }
      // Los montos se comparan moneda por moneda: cambiar la moneda por defecto no los cuenta como cambiados.
      if (!iguales(b[borrador.default_currency]?.[campo], o[borrador.default_currency]?.[campo])) {
        lista.push({ campo, etiqueta: ETIQUETAS[campo] });
      }
      for (const moneda of otras) {
        if (!iguales(b[moneda]?.[campo], o[moneda]?.[campo])) {
          lista.push({ campo, etiqueta: `${ETIQUETAS[campo]} (${simboloMoneda(moneda)})`, moneda });
        }
      }
    }
    return lista;
  }, [borrador, original]);

  /** «Antes:» de un campo; los montos, en `moneda` (por defecto, la de por defecto del borrador). */
  const antes = useCallback(
    (k: CampoPolitica, moneda?: string): string | null => {
      if (!original || !borrador) return null;
      const spec = CAMPOS[k];
      let v: unknown;
      if (esMonto(k)) {
        const m = moneda ?? borrador.default_currency;
        const actual = montosPorMoneda(borrador)[m]?.[k];
        v = montosPorMoneda(original)[m]?.[k];
        if (iguales(actual, v)) return null;
      } else {
        if (iguales(borrador[k], original[k])) return null;
        v = original[k];
      }
      if (spec.tipo === 'bool') return v ? 'Sí' : 'No';
      if (spec.tipo === 'opcion') return spec.opciones[v as string] ?? String(v);
      if (spec.tipo === 'lista') return (v as string[]).map(simboloMoneda).join(', ') || 'ninguna';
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
    if (soloLectura || !borrador || !original || !cambios.length) return;
    const cambioMoneda = borrador.default_currency !== original.default_currency;
    // Con otra moneda por defecto, sus montos van todos: el backend los toma como de la moneda nueva.
    const campos = [
      ...new Set<CampoPolitica>([...cambios.filter((c) => !c.moneda).map((c) => c.campo), ...(cambioMoneda ? CAMPOS_MONTO : [])]),
    ];
    const otras = monedasCambiadas(borrador, original);
    const invalidos = validar(borrador, campos, otras);
    if (Object.keys(invalidos).length) {
      setErrores(invalidos);
      setResumenError('Revisa los campos marcados.');
      return;
    }
    const cuerpo: Record<string, unknown> = Object.fromEntries(campos.map((k) => [k, aApi(k, borrador[k])]));
    // Cada moneda que va en `currency_limits` reemplaza su entrada entera: se manda completa.
    if (otras.length) cuerpo.currency_limits = Object.fromEntries(otras.map((c) => [c, entradaApi(borrador.currency_limits[c])]));
    setGuardando(true);
    setError(null);
    setResumenError(null);
    setMonedaMoraError(null);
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
      const r = apiFieldErrors(e, ETIQUETAS_API);
      const campos400 = { ...r.fields };
      // «Falta el monto de mora en US$.»: va al monto de mora de esa moneda, en 03.
      for (const llave of ['late_fee_fixed_amount', 'currency_limits']) {
        const moneda = campos400[llave] ? monedaDeMensaje(campos400[llave]) : null;
        if (!moneda) continue;
        if (moneda !== borrador.default_currency) {
          campos400[llaveMonto('late_fee_fixed_amount', moneda)] = campos400[llave];
          delete campos400[llave];
        } else campos400.late_fee_fixed_amount = campos400[llave];
        setMonedaMoraError({ moneda });
      }
      setError(e);
      setErrores(campos400);
      setResumenError(r.summary);
    } finally {
      setGuardando(false);
    }
  }, [soloLectura, borrador, original, cambios, qc, refreshTenant]);

  /**
   * Lo que ve una sección con el segmentado en `moneda`: los montos de esa moneda
   * (leen y escriben `currency_limits` si no es la de por defecto) y sus errores.
   */
  const vista = useCallback(
    (moneda: string): SeccionProps | null => {
      if (!borrador) return null;
      const propia = moneda === borrador.default_currency;
      const montos = propia ? null : { ...MONTOS_VACIOS, ...borrador.currency_limits[moneda] };
      const erroresVista: Record<string, string> = {};
      for (const [k, msg] of Object.entries(errores)) if (!k.includes('@') && (propia || !esMonto(k))) erroresVista[k] = msg;
      if (!propia) for (const k of CAMPOS_MONTO) if (errores[llaveMonto(k, moneda)]) erroresVista[k] = errores[llaveMonto(k, moneda)];
      return {
        borrador: montos ? { ...borrador, ...montos } : borrador,
        set: ((k: CampoPolitica, v: Politica[CampoPolitica]) => (esMonto(k) ? setMonto(k, moneda, v as string) : set(k, v))) as typeof set,
        antes: (k: CampoPolitica) => antes(k, moneda),
        soloLectura,
        errores: erroresVista,
        moneda,
      };
    },
    [borrador, errores, set, setMonto, antes, soloLectura],
  );

  return {
    original,
    borrador,
    set,
    setMonto,
    setMonedaDefecto,
    vista,
    cambios,
    antes,
    guardar,
    descartar,
    guardando,
    error,
    errores,
    resumenError,
    monedaMoraError,
    soloLectura,
    /** Moneda por defecto del borrador. */
    moneda: borrador?.default_currency ?? 'DOP',
    monedas: borrador ? monedasAdmitidas(borrador) : ['DOP'],
    cargando: consulta.isLoading,
    errorCarga: consulta.error,
    recargar: consulta.refetch,
  };
}

export type BorradorPolitica = ReturnType<typeof useBorradorPolitica>;

/** Lo que recibe cada sección. */
export interface SeccionProps {
  borrador: Politica;
  set: <K extends CampoPolitica>(k: K, v: Politica[K]) => void;
  antes: (k: CampoPolitica) => string | null;
  soloLectura: boolean;
  errores: Record<string, string>;
  moneda: string;
  /** Segmentado de moneda de la sección (02–05), si la financiera admite más de una. */
  seg?: ReactNode;
}
