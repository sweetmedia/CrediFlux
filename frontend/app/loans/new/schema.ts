/**
 * Solicitud de préstamo: pasos, etiquetas, borrador, validación por paso y payload.
 * Los montos de cuota NO se calculan aquí: salen de POST /api/loans/calculate/.
 */
import type { ContractTemplate } from '@/lib/api/contracts';
import { cleanPayload } from '@/lib/forms/clean-payload';
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';
import { parseMoney } from '@/app/customers/new/schema';

export const STEPS = ['Cliente', 'Préstamo', 'Términos', 'Garantías', 'Garantes', 'Revisión'];

export const STEP_DESC = [
  'Paso 1 de 6 · elige a quién le vas a prestar.',
  'Paso 2 de 6 · tipo, monto y propósito.',
  'Paso 3 de 6 · tasa, plazo, frecuencia y método.',
  'Paso 4 de 6 · bienes que respaldan el préstamo.',
  'Paso 5 de 6 · fiadores solidarios.',
  'Paso 6 de 6 · revisa y envía a aprobación.',
];

export type LoanType = 'personal' | 'business' | 'auto' | 'mortgage' | 'payday' | 'student';
export type Frequency = 'daily' | 'weekly' | 'biweekly' | 'monthly';
export type Method = 'flat' | 'saldo_insoluto' | 'french' | 'german';

export const LOAN_TYPES: { value: LoanType; label: string; desc: string }[] = [
  { value: 'personal', label: 'Personal', desc: 'Consumo, sin garantía real' },
  { value: 'business', label: 'Negocio', desc: 'Capital de trabajo, mercancía' },
  { value: 'auto', label: 'Vehículo', desc: 'Compra o con vehículo en garantía' },
  { value: 'mortgage', label: 'Hipotecario', desc: 'Con inmueble en garantía' },
  { value: 'payday', label: 'Nómina', desc: 'Descuento por empleador' },
  { value: 'student', label: 'Estudiantil', desc: 'Matrícula y estudios' },
];

export const FREQUENCIES: { value: Frequency; label: string; perMonth: number }[] = [
  { value: 'daily', label: 'Diario', perMonth: 30 },
  { value: 'weekly', label: 'Semanal', perMonth: 4 },
  { value: 'biweekly', label: 'Quincenal', perMonth: 2 },
  { value: 'monthly', label: 'Mensual', perMonth: 1 },
];

export const METHODS: { value: Method; title: string; short: string; desc: string; fixed: boolean }[] = [
  { value: 'flat', title: 'Flat · interés fijo', short: 'Flat', desc: 'Interés sobre el monto original. Cuota simple, muy usada en financieras pequeñas.', fixed: true },
  { value: 'saldo_insoluto', title: 'Saldo insoluto', short: 'Saldo insoluto', desc: 'Interés sobre lo que se debe. La cuota baja con el tiempo.', fixed: false },
  { value: 'french', title: 'Francés · cuota fija', short: 'Francés', desc: 'Misma cuota todo el plazo. Al inicio paga más interés, luego más capital.', fixed: true },
  { value: 'german', title: 'Alemán · capital fijo', short: 'Alemán', desc: 'Mismo capital en cada cuota; el pago total va bajando.', fixed: false },
];

/** Etiquetas en español de cada campo de POST /api/loans/. */
export const LOAN_LABELS: Record<string, string> = {
  customer: 'Cliente',
  loan_type: 'Tipo de préstamo',
  principal_amount: 'Monto',
  loan_officer: 'Oficial asignado',
  purpose: 'Propósito',
  notes: 'Notas internas',
  interest_rate: 'Tasa mensual',
  term_months: 'Plazo',
  payment_frequency: 'Frecuencia de pago',
  interest_type: 'Método de amortización',
  application_date: 'Fecha de solicitud',
  first_payment_date: 'Primer pago',
  payment_amount: 'Cuota',
  contract_template: 'Plantilla de contrato',
  special_terms: 'Términos especiales',
};

/** Campo de la API → paso (base 1) donde se corrige. */
export const LOAN_FIELD_STEP: Record<string, number> = {
  customer: 1,
  loan_type: 2,
  principal_amount: 2,
  loan_officer: 2,
  purpose: 2,
  notes: 2,
  interest_rate: 3,
  term_months: 3,
  payment_frequency: 3,
  interest_type: 3,
  first_payment_date: 3,
  payment_amount: 3,
  contract_template: 6,
  special_terms: 6,
};

export const CONTRACT_STATUS_LABEL: Record<string, string> = {
  draft: 'en borrador',
  pending_signature: 'pendiente de firma',
  signed: 'firmado',
  active: 'vigente',
  completed: 'completado',
  cancelled: 'cancelado',
};

// ---------------------------------------------------------------- garantías

export type CollateralType = 'vehicle' | 'property' | 'equipment' | 'inventory' | 'securities' | 'cash_deposit' | 'other';

export const COLLATERAL_TYPES: { value: CollateralType; label: string }[] = [
  { value: 'vehicle', label: 'Vehículo' },
  { value: 'property', label: 'Inmueble' },
  { value: 'equipment', label: 'Equipo' },
  { value: 'inventory', label: 'Inventario' },
  { value: 'securities', label: 'Valores' },
  { value: 'cash_deposit', label: 'Depósito' },
  { value: 'other', label: 'Otro' },
];

export interface CollateralDraft {
  collateral_type: CollateralType;
  description: string;
  estimated_value: string;
  /** Marca, modelo, año, placa… según el tipo (como lo guarda la API en `metadata`). */
  metadata: Record<string, string>;
  /** Foto o documento; no viaja al borrador guardado. */
  photo?: File | null;
}

export const emptyCollateral = (type: CollateralType): CollateralDraft => ({
  collateral_type: type,
  description: '',
  estimated_value: '',
  metadata: {},
  photo: null,
});

// ----------------------------------------------------------------- garantes

export type GuarantorRelationship = 'spouse' | 'parent' | 'sibling' | 'friend' | 'business_partner' | 'coworker' | 'other';

export const GUARANTOR_RELATIONSHIPS: { value: GuarantorRelationship; label: string }[] = [
  { value: 'sibling', label: 'Hermano/a' },
  { value: 'spouse', label: 'Cónyuge' },
  { value: 'parent', label: 'Padre/Madre' },
  { value: 'friend', label: 'Amigo/a' },
  { value: 'business_partner', label: 'Socio' },
  { value: 'coworker', label: 'Compañero de trabajo' },
  { value: 'other', label: 'Otro' },
];

export const MAX_GUARANTORS = 3;

export interface GuarantorDraft {
  id_type: 'cedula' | 'passport';
  id_number: string;
  relationship: GuarantorRelationship | '';
  first_name: string;
  last_name: string;
  date_of_birth: string;
  phone: string;
  address: string;
  employer_name: string;
  occupation: string;
  monthly_income: string;
  /** Datos traídos del padrón JCE (nombre y apellidos con candado). */
  padron: boolean;
  /** «Ya es garante de …» según guarantor-check, para mostrarlo en la lista. */
  ya_garante: string[];
}

export const emptyGuarantor = (): GuarantorDraft => ({
  id_type: 'cedula',
  id_number: '',
  relationship: '',
  first_name: '',
  last_name: '',
  date_of_birth: '',
  phone: '',
  address: '',
  employer_name: '',
  occupation: '',
  monthly_income: '',
  padron: false,
  ya_garante: [],
});

// ------------------------------------------------------------------ borrador

export interface LoanDraft {
  customer: string;
  /** Nombre para mostrar al retomar el borrador sin volver a buscar. */
  customer_name: string;
  loan_type: LoanType | '';
  principal_amount: string;
  purpose: string;
  notes: string;
  interest_rate: string;
  term_months: string;
  payment_frequency: Frequency;
  interest_type: Method;
  /** Desembolso previsto: sólo sirve para calcular el primer pago (no viaja a la API). */
  disbursement_date: string;
  payday: string;
  collaterals: CollateralDraft[];
  guarantors: GuarantorDraft[];
  contract_template: string;
  special_terms: string;
  /** Moneda del préstamo (código ISO); vacía = la por defecto de la financiera (ver `monedaDe`). */
  moneda: string;
}

export function todayISO(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export function emptyDraft(today = todayISO()): LoanDraft {
  return {
    customer: '',
    customer_name: '',
    loan_type: '',
    principal_amount: '',
    purpose: '',
    notes: '',
    interest_rate: '',
    term_months: '',
    payment_frequency: 'monthly',
    interest_type: 'french',
    disbursement_date: today,
    payday: String(Number(today.slice(8, 10))),
    collaterals: [],
    guarantors: [],
    contract_template: '',
    special_terms: '',
    moneda: '',
  };
}

const isFrequency = (v: string | null): v is Frequency => FREQUENCIES.some((f) => f.value === v);
const isMethod = (v: string | null): v is Method => METHODS.some((m) => m.value === v);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONEDA = /^[A-Z]{3}$/;

/**
 * Prefill de la calculadora (`principal, rate, term, frequency, method, start_date, currency`).
 * La moneda se acepta tal cual; si la financiera no la admite, `monedaDe` usa la por defecto.
 * La calculadora cuenta cuotas; el préstamo, meses: se convierte con las cuotas por mes.
 */
export function prefillFromParams(params: URLSearchParams, base: LoanDraft): { draft: LoanDraft; aviso: string | null } {
  const d = { ...base };
  let aviso: string | null = null;
  const principal = params.get('principal');
  const rate = params.get('rate');
  const term = params.get('term');
  const frequency = params.get('frequency');
  const method = params.get('method');
  const start = params.get('start_date');
  const customer = params.get('customer');
  const moneda = params.get('currency')?.toUpperCase() ?? '';

  if (customer) d.customer = customer;
  if (ISO_MONEDA.test(moneda)) d.moneda = moneda;
  if (principal && parseMoney(principal) !== undefined) d.principal_amount = principal;
  if (rate && Number.isFinite(Number(rate))) d.interest_rate = rate;
  if (isFrequency(frequency)) d.payment_frequency = frequency;
  if (isMethod(method)) d.interest_type = method;
  if (start && ISO_DATE.test(start)) {
    d.disbursement_date = start;
    d.payday = String(Number(start.slice(8, 10)));
  }
  const cuotas = term ? Number(term) : NaN;
  if (Number.isInteger(cuotas) && cuotas > 0) {
    const perMonth = perMonthOf(d.payment_frequency);
    const meses = Math.max(1, Math.ceil(cuotas / perMonth));
    d.term_months = String(meses);
    if (meses * perMonth !== cuotas) {
      aviso = `La calculadora usó ${cuotas} cuotas; el plazo quedó en ${meses} ${meses === 1 ? 'mes' : 'meses'} (${meses * perMonth} cuotas).`;
    }
  }
  return { draft: d, aviso };
}

export function hasPrefill(params: URLSearchParams): boolean {
  return ['principal', 'rate', 'term', 'frequency', 'method', 'start_date'].some((k) => params.has(k));
}

// ------------------------------------------------------------------- fechas

export const perMonthOf = (f: Frequency) => FREQUENCIES.find((x) => x.value === f)?.perMonth ?? 1;

/** Tope de cuotas de POST /calculate/ (LoanCalculatorInputSerializer.term max_value). */
export const MAX_PAYMENTS = 600;

/** Número de cuotas de un plazo en meses (igual que apps.loans.amortization.number_of_payments). */
export function numberOfPayments(termMonths: number, f: Frequency): number {
  return Math.trunc(termMonths * perMonthOf(f));
}

function parseISO(iso: string): Date | null {
  if (!ISO_DATE.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return Number.isNaN(date.getTime()) ? null : date;
}

const daysIn = (y: number, m: number) => new Date(y, m + 1, 0).getDate();

/** Suma meses sin arrastrar el día: 31-ene + 1 = 28-feb, 31-ene + 2 = 31-mar. */
function addMonths(base: Date, months: number, day = base.getDate()): Date {
  const y = base.getFullYear();
  const m = base.getMonth() + months;
  const target = new Date(y, m, 1);
  return new Date(target.getFullYear(), target.getMonth(), Math.min(day, daysIn(target.getFullYear(), target.getMonth())));
}

const addDays = (base: Date, days: number) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);

/**
 * Primer pago: mensual → el día de pago del mes siguiente al desembolso
 * (ajustado al último día si el mes es más corto); otras frecuencias → un período después.
 * `graciaDias` (la «Gracia antes del primer pago» de la política) se suma al final.
 */
export function firstPaymentDate(disbursement: string, f: Frequency, payday: string, graciaDias = 0): string {
  const base = parseISO(disbursement);
  if (!base) return '';
  const gracia = Number.isInteger(graciaDias) && graciaDias > 0 ? graciaDias : 0;
  if (f === 'monthly') {
    const day = Number(payday);
    const d = Number.isInteger(day) && day >= 1 && day <= 31 ? day : base.getDate();
    return todayISO(addDays(addMonths(base, 1, d), gracia));
  }
  const step = { daily: 1, weekly: 7, biweekly: 14 }[f];
  return todayISO(addDays(base, step + gracia));
}

/** Vencimientos desde el primer pago (como apps.loans.amortization.schedule_due_dates). */
export function dueDates(first: string, f: Frequency, n: number): string[] {
  const base = parseISO(first);
  if (!base) return [];
  return Array.from({ length: n }, (_, i) => {
    if (f === 'monthly') return todayISO(addMonths(base, i));
    const step = { daily: 1, weekly: 7, biweekly: 14 }[f];
    return todayISO(addDays(base, step * i));
  });
}

// ------------------------------------------------------------------ política

export interface LoanPolicy {
  default_interest_rate?: number | string | null;
  min_interest_rate?: number | string | null;
  max_interest_rate?: number | string | null;
  min_loan_amount?: number | string | null;
  max_loan_amount?: number | string | null;
  min_loan_term_months?: number | string | null;
  max_loan_term_months?: number | string | null;
  default_grace_period_days?: number | string | null;
  /** Moneda por defecto de la financiera (DOP si no viene). */
  default_currency?: string | null;
  /** La financiera presta también en `supported_currencies` (si no, sólo en la por defecto). */
  allow_multiple_currencies?: boolean;
  supported_currencies?: string[] | null;
  /** Montos de la política de cada moneda que no es la de por defecto. */
  currency_limits?: Record<string, Partial<Record<string, string | null>>> | null;
}

/** Monedas en que presta la financiera: la por defecto primero, más las admitidas si se admiten varias. */
export function monedasAdmitidas(policy: LoanPolicy | null): string[] {
  const porDefecto = policy?.default_currency || 'DOP';
  const monedas = [porDefecto];
  if (policy?.allow_multiple_currencies) {
    for (const c of policy.supported_currencies ?? []) if (!monedas.includes(c)) monedas.push(c);
  }
  return monedas;
}

/** Moneda del préstamo: la del borrador si la financiera la admite; si no, la por defecto. */
export function monedaDe(d: Pick<LoanDraft, 'moneda'>, policy: LoanPolicy | null): string {
  const admitidas = monedasAdmitidas(policy);
  return d.moneda && admitidas.includes(d.moneda) ? d.moneda : admitidas[0];
}

/** Símbolo de la moneda del préstamo (monto, cuotas, intereses). */
export function simboloDe(d: Pick<LoanDraft, 'moneda'>, policy: LoanPolicy | null): string {
  return simboloMoneda(monedaDe(d, policy));
}

/** Símbolo de la moneda por defecto: garantías e ingresos de garantes se guardan en ella. */
export function simboloPorDefecto(policy: LoanPolicy | null): string {
  return simboloMoneda(policy?.default_currency || 'DOP');
}

/** Por qué no hay LTV ni cuota / ingreso: no se dividen montos de monedas distintas. */
export const NO_SE_COMPARA = 'No se compara: el préstamo está en otra moneda';

/** Campos de monto que cambian por moneda (como `CAMPOS_MONTO_POR_MONEDA` del backend). */
const MONTOS_POR_MONEDA = ['min_loan_amount', 'max_loan_amount'] as const;

/**
 * La política vista en `moneda`: en la por defecto, tal cual; en otra, sus montos salen de
 * `currency_limits[moneda]` (sin entrada = sin mínimo ni tope). Tasas y plazos no cambian.
 */
export function politicaEn(policy: LoanPolicy | null, moneda: string): LoanPolicy | null {
  if (!policy || moneda === (policy.default_currency || 'DOP')) return policy;
  const propios = policy.currency_limits?.[moneda] ?? {};
  const vista: LoanPolicy = { ...policy };
  for (const k of MONTOS_POR_MONEDA) vista[k] = propios[k] ?? null;
  return vista;
}

/** null/""/0 en un tope mínimo = sin mínimo; null en un máximo = «Sin tope». */
export function num(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** «Gracia antes del primer pago» de la política, en días (0–90; fuera de rango o vacío = 0). */
export function graciaPolitica(policy: LoanPolicy | null): number {
  const n = num(policy?.default_grace_period_days);
  return n !== null && Number.isInteger(n) && n > 0 && n <= 90 ? n : 0;
}

/** Texto de la política de monto bajo «Monto», en `moneda` (por omisión, la por defecto). */
export function montoPolitica(policy: LoanPolicy | null, moneda = policy?.default_currency || 'DOP'): string {
  const vista = politicaEn(policy, moneda);
  const max = num(vista?.max_loan_amount);
  const min = num(vista?.min_loan_amount);
  const s = `${simboloMoneda(moneda)} `;
  const tope = `Monto máximo: ${max === null ? 'Sin tope' : formatMoney(max, s, 0)}`;
  return min !== null && min > 0 ? `${tope} · mínimo ${formatMoney(min, s, 0)}` : tope;
}

/** Texto de la política de tasa bajo «Tasa mensual». */
export function tasaPolitica(policy: LoanPolicy | null): string {
  const max = num(policy?.max_interest_rate);
  const min = num(policy?.min_interest_rate);
  const tope = `Tasa máxima: ${max === null ? 'Sin tope' : `${max}% mensual`}`;
  return min !== null && min > 0 ? `${tope} · mínima ${min}% mensual` : tope;
}

export function anual(rate: string): string | null {
  const r = rate.trim() === '' ? NaN : Number(rate);
  if (!Number.isFinite(r)) return null;
  return `${(Math.round(r * 12 * 100) / 100).toString()}%`;
}

/** «entre 1 y 60 meses», «de al menos 3 meses», «de hasta 60 meses». */
export function plazoPolitica(min: number | null, max: number | null): string {
  if (min !== null && max !== null) return `entre ${min} y ${max} meses`;
  if (min !== null) return `de al menos ${min} ${min === 1 ? 'mes' : 'meses'}`;
  if (max !== null) return `de hasta ${max} ${max === 1 ? 'mes' : 'meses'}`;
  return 'sin límite';
}

/** Mensaje cuando el plazo y la frecuencia pasan el tope de cuotas. */
export function cuotasDeMas(plazo: number, f: Frequency): string {
  const label = FREQUENCIES.find((x) => x.value === f)?.label.toLowerCase() ?? f;
  return `Con pago ${label}, ${plazo} meses son ${numberOfPayments(plazo, f)} cuotas; el máximo es ${MAX_PAYMENTS}. Reduce el plazo o cambia la frecuencia.`;
}

// --------------------------------------------------------------- validación

export function validateStep(step: number, d: LoanDraft, policy: LoanPolicy | null): Record<string, string> {
  const e: Record<string, string> = {};
  if (step === 1 && !d.customer) e.customer = 'Elige un cliente.';
  if (step === 2) {
    if (!d.loan_type) e.loan_type = 'Elige el tipo de préstamo.';
    // Topes de monto en la moneda del préstamo.
    const moneda = monedaDe(d, policy);
    const vista = politicaEn(policy, moneda);
    const simbolo = simboloMoneda(moneda);
    const monto = parseMoney(d.principal_amount);
    const max = num(vista?.max_loan_amount);
    const min = num(vista?.min_loan_amount);
    if (monto === undefined || monto <= 0) e.principal_amount = 'Escribe un monto mayor que cero.';
    else if (max !== null && monto > max) e.principal_amount = `El monto pasa el máximo de la política (${simbolo} ${max.toLocaleString('en-US')}).`;
    else if (min !== null && min > 0 && monto < min) e.principal_amount = `El monto es menor al mínimo de la política (${simbolo} ${min.toLocaleString('en-US')}).`;
  }
  if (step === 3) {
    const tasa = d.interest_rate.trim() === '' ? NaN : Number(d.interest_rate);
    const max = num(policy?.max_interest_rate);
    const min = num(policy?.min_interest_rate);
    if (!Number.isFinite(tasa) || tasa < 0) e.interest_rate = 'Escribe la tasa mensual (0 o más).';
    else if (tasa > 100) e.interest_rate = 'La tasa mensual no puede pasar de 100%.';
    else if (max !== null && tasa > max) e.interest_rate = `La tasa pasa el máximo de la política (${max}% mensual).`;
    else if (min !== null && tasa < min) e.interest_rate = `La tasa es menor al mínimo de la política (${min}% mensual).`;

    const plazo = Number(d.term_months);
    const pmin = num(policy?.min_loan_term_months);
    const pmax = num(policy?.max_loan_term_months);
    if (!Number.isInteger(plazo) || plazo < 1) e.term_months = 'Escribe el plazo en meses (1 o más).';
    else if ((pmin !== null && plazo < pmin) || (pmax !== null && plazo > pmax)) {
      e.term_months = `El plazo debe ser ${plazoPolitica(pmin, pmax)} según la política.`;
    } else if (numberOfPayments(plazo, d.payment_frequency) > MAX_PAYMENTS) {
      e.term_months = cuotasDeMas(plazo, d.payment_frequency);
    }
    if (!parseISO(d.disbursement_date)) e.disbursement_date = 'Elige la fecha de desembolso.';
    if (d.payment_frequency === 'monthly') {
      const dia = Number(d.payday);
      if (!Number.isInteger(dia) || dia < 1 || dia > 31) e.payday = 'Escribe un día entre 1 y 31.';
    }
  }
  if (step === 4) {
    d.collaterals.forEach((c, i) => {
      const valor = parseMoney(c.estimated_value);
      if (valor === undefined || valor <= 0) e[`collateral-${i}-estimated_value`] = 'Escribe el valor tasado.';
      if (c.collateral_type === 'vehicle') {
        if (!c.metadata.brand) e[`collateral-${i}-brand`] = 'Elige la marca.';
        if (!c.metadata.model) e[`collateral-${i}-model`] = 'Elige el modelo.';
      }
      if (c.collateral_type === 'property' && !c.metadata.address?.trim()) e[`collateral-${i}-address`] = 'Escribe la dirección del inmueble.';
      if (!['vehicle', 'property', 'equipment'].includes(c.collateral_type) && !c.description.trim()) {
        e[`collateral-${i}-description`] = 'Describe la garantía.';
      }
    });
  }
  return e;
}

/** Errores del formulario de garante antes de agregarlo a la lista. */
export function validateGuarantor(g: GuarantorDraft): Record<string, string> {
  const e: Record<string, string> = {};
  const digits = g.id_number.replace(/\D/g, '');
  if (!g.id_number.trim()) e['g-id_number'] = 'Escribe el documento.';
  else if (g.id_type === 'cedula' && digits.length !== 11) e['g-id_number'] = 'La cédula lleva 11 dígitos.';
  if (!g.relationship) e['g-relationship'] = 'Elige la relación.';
  if (!g.first_name.trim()) e['g-first_name'] = 'Escribe el nombre.';
  if (!g.last_name.trim()) e['g-last_name'] = 'Escribe los apellidos.';
  if (!g.phone.trim()) e['g-phone'] = 'Escribe el teléfono.';
  else if (!/^\+?\d[\d\s()-]{6,}$/.test(g.phone.trim())) e['g-phone'] = 'El teléfono no es válido.';
  if (!g.address.trim()) e['g-address'] = 'Escribe la dirección.';
  if (g.monthly_income.trim() && parseMoney(g.monthly_income) === undefined) e['g-monthly_income'] = 'Escribe sólo números.';
  return e;
}

export const guarantorStarted = (g: GuarantorDraft) =>
  !!(g.id_number.trim() || g.first_name.trim() || g.last_name.trim() || g.phone.trim() || g.address.trim());

// --------------------------------------------------------------- plantillas

/** Plantillas activas que sirven para el tipo (sin tipos = todos). */
export function applicableTemplates(list: ContractTemplate[], type: LoanType | ''): ContractTemplate[] {
  if (!type) return [];
  return list.filter((t) => t.is_active && (!t.loan_types?.length || t.loan_types.includes(type)));
}

/** La misma que elige el servidor (get_default_contract_template): primero las por defecto. */
export function defaultTemplate(list: ContractTemplate[], type: LoanType | ''): ContractTemplate | null {
  const ok = applicableTemplates(list, type);
  return ok.find((t) => t.is_default) ?? ok[0] ?? null;
}

// ------------------------------------------------------------------ payload

/** `extra.moneda`: la del préstamo (`monedaDe`); monto y cuota van en ella (vacía: no se envía). */
export function buildLoanPayload(d: LoanDraft, extra: { payment_amount: number; moneda: string; loan_officer?: number; graciaDias?: number }) {
  return cleanPayload({
    customer: d.customer,
    loan_type: d.loan_type,
    principal_amount: parseMoney(d.principal_amount),
    principal_amount_currency: extra.moneda,
    interest_rate: Number(d.interest_rate),
    interest_type: d.interest_type,
    term_months: Number(d.term_months),
    payment_frequency: d.payment_frequency,
    payment_amount: extra.payment_amount,
    payment_amount_currency: extra.moneda,
    first_payment_date: firstPaymentDate(d.disbursement_date, d.payment_frequency, d.payday, extra.graciaDias),
    loan_officer: extra.loan_officer,
    purpose: d.purpose.trim(),
    notes: d.notes.trim(),
    contract_template: d.contract_template,
    special_terms: d.special_terms.trim(),
  });
}

/** Garantía → cuerpo de POST /collaterals/ (multipart si trae foto). */
export function buildCollateralBody(c: CollateralDraft, loanId: string): FormData | Record<string, unknown> {
  const metadata = cleanPayload(c.metadata);
  if (metadata.year) (metadata as Record<string, unknown>).year = Number(metadata.year);
  const base = cleanPayload({
    loan: loanId,
    collateral_type: c.collateral_type,
    description: c.description.trim() || describeCollateral(c),
    estimated_value: parseMoney(c.estimated_value),
    status: 'active',
  });
  const body: Record<string, unknown> = { ...base };
  if (Object.keys(metadata).length) body.metadata = metadata;
  if (!c.photo) return body;
  const form = new FormData();
  for (const [k, v] of Object.entries(body)) form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  form.append('photos', c.photo);
  return form;
}

export function describeCollateral(c: CollateralDraft): string {
  const m = c.metadata;
  const label = COLLATERAL_TYPES.find((t) => t.value === c.collateral_type)?.label ?? 'Garantía';
  if (c.collateral_type === 'vehicle') return [m.brand, m.model, m.year].filter(Boolean).join(' ') || label;
  if (c.collateral_type === 'property') return m.address || label;
  if (c.collateral_type === 'equipment') return [m.brand, m.model].filter(Boolean).join(' ') || label;
  return c.description.trim() || label;
}
