/**
 * Alta de cliente en 5 pasos: datos del borrador, validación por paso, etiquetas
 * en español de cada campo de la API y el paso donde vive cada uno (los reusa
 * la edición del cliente).
 */
import type { Customer, EmploymentStatus, HousingType, MaritalStatus } from '@/types';
import type { CustomerReferenceRelationship } from '@/lib/api/customers';
import { cleanPayload } from '@/lib/forms/clean-payload';
import { validateDominicanID } from '@/lib/utils/rd-validation';
import { cleanIDNumber } from '@/lib/utils/id-formatter';

export const STEPS = ['Identidad', 'Datos personales', 'Laboral', 'Referencias', 'Confirmar'];

/** Etiqueta en español de cada campo de Customer que puede devolver la API. */
export const CUSTOMER_LABELS: Record<string, string> = {
  id_type: 'Tipo de identificación',
  id_number: 'Número de identificación',
  id_expiry_date: 'Vencimiento del documento',
  id_document: 'Documento de identidad',
  first_name: 'Nombres',
  middle_name: 'Segundo nombre',
  last_name: 'Apellidos',
  date_of_birth: 'Fecha de nacimiento',
  gender: 'Sexo',
  marital_status: 'Estado civil',
  birth_place: 'Lugar de nacimiento',
  nickname: 'Apodo',
  phone: 'Teléfono',
  alternate_phone: 'Celular',
  email: 'Email',
  address_line1: 'Dirección',
  address_line2: 'Dirección (línea 2)',
  sector: 'Sector',
  municipality: 'Municipio',
  city: 'Ciudad',
  state: 'Provincia',
  postal_code: 'Código postal',
  country: 'País',
  occupation: 'Ocupación',
  employer_name: 'Empleador',
  employment_status: 'Situación laboral',
  employment_start_date: 'Fecha de ingreso al empleo',
  monthly_income: 'Ingresos mensuales',
  housing_type: 'Tipo de vivienda',
  supervisor_name: 'Nombre del supervisor',
  supervisor_phone: 'Teléfono del supervisor',
  credit_score: 'Puntaje de crédito',
  status: 'Estado',
  notes: 'Notas',
  photo: 'Foto',
};

/** Paso (base 1) donde se corrige cada campo que el formulario tiene. Los demás van sólo al resumen. */
export const CUSTOMER_FIELD_STEP: Record<string, 1 | 2 | 3 | 4> = {
  id_type: 1,
  id_number: 1,
  first_name: 2,
  middle_name: 2,
  last_name: 2,
  date_of_birth: 2,
  gender: 2,
  marital_status: 2,
  birth_place: 2,
  nickname: 2,
  phone: 2,
  alternate_phone: 2,
  email: 2,
  address_line1: 2,
  sector: 2,
  municipality: 2,
  city: 2,
  state: 2,
  occupation: 3,
  employer_name: 3,
  employment_status: 3,
  employment_start_date: 3,
  monthly_income: 3,
  housing_type: 3,
  supervisor_name: 3,
  supervisor_phone: 3,
};

/** Las 31 provincias y el Distrito Nacional; se guarda el nombre en `state`. */
export const PROVINCIAS_RD = [
  'Azua', 'Bahoruco', 'Barahona', 'Dajabón', 'Distrito Nacional', 'Duarte', 'El Seibo',
  'Elías Piña', 'Espaillat', 'Hato Mayor', 'Hermanas Mirabal', 'Independencia',
  'La Altagracia', 'La Romana', 'La Vega', 'María Trinidad Sánchez', 'Monseñor Nouel',
  'Monte Cristi', 'Monte Plata', 'Pedernales', 'Peravia', 'Puerto Plata', 'Samaná',
  'San Cristóbal', 'San José de Ocoa', 'San Juan', 'San Pedro de Macorís',
  'Sánchez Ramírez', 'Santiago', 'Santiago Rodríguez', 'Santo Domingo', 'Valverde',
];

export const ID_TYPE_OPTIONS = [
  { value: 'cedula', label: 'Cédula', numberLabel: 'Número de cédula', placeholder: '000-0000000-0' },
  { value: 'passport', label: 'Pasaporte', numberLabel: 'Número de pasaporte', placeholder: 'Ej: RD1234567' },
  { value: 'rnc', label: 'RNC', numberLabel: 'Número de RNC', placeholder: '0-00-00000-0' },
] as const;
export type NewCustomerIdType = (typeof ID_TYPE_OPTIONS)[number]['value'];

export const GENDER_OPTIONS = [
  { value: 'F', label: 'Femenino' },
  { value: 'M', label: 'Masculino' },
  { value: 'O', label: 'Otro' },
] as const;

export const MARITAL_OPTIONS: { value: MaritalStatus; label: string }[] = [
  { value: 'S', label: 'Soltero/a' },
  { value: 'C', label: 'Casado/a' },
  { value: 'U', label: 'Unión libre' },
  { value: 'D', label: 'Divorciado/a' },
  { value: 'V', label: 'Viudo/a' },
];

export const EMPLOYMENT_OPTIONS: { value: EmploymentStatus; label: string }[] = [
  { value: 'employed', label: 'Empleado/a' },
  { value: 'self_employed', label: 'Independiente' },
  { value: 'unemployed', label: 'Desempleado/a' },
  { value: 'retired', label: 'Retirado/a' },
];

export const HOUSING_OPTIONS: { value: HousingType; label: string }[] = [
  { value: 'propia', label: 'Propia' },
  { value: 'alquilada', label: 'Alquilada' },
  { value: 'familiar', label: 'Familiar' },
];

export const RELATIONSHIP_OPTIONS: { value: CustomerReferenceRelationship; label: string }[] = [
  { value: 'familiar', label: 'Familiar' },
  { value: 'personal', label: 'Amigo/a o vecino/a' },
  { value: 'laboral', label: 'Compañero/a de trabajo' },
  { value: 'comercial', label: 'Comercial' },
];

export const MAX_REFERENCES = 3;

export interface ReferenceDraft {
  full_name: string;
  phone: string;
  relationship: CustomerReferenceRelationship | '';
}

export interface CustomerDraft {
  id_type: NewCustomerIdType;
  /** Tal como se ve (con guiones en cédula/RNC). */
  id_number: string;
  first_name: string;
  apellido1: string;
  apellido2: string;
  date_of_birth: string;
  gender: string;
  marital_status: string;
  /** Del padrón (con candado) o escrito a mano. */
  birth_place: string;
  nickname: string;
  phone: string;
  phone_whatsapp: boolean;
  alternate_phone: string;
  alternate_whatsapp: boolean;
  email: string;
  address_line1: string;
  sector: string;
  city: string;
  municipality: string;
  state: string;
  occupation: string;
  employer_name: string;
  employment_status: string;
  monthly_income: string;
  housing_type: string;
  work_phone: string;
  employment_start_date: string;
  supervisor_name: string;
  supervisor_phone: string;
  references: ReferenceDraft[];
}

export const emptyReference = (): ReferenceDraft => ({ full_name: '', phone: '', relationship: '' });

export function emptyDraft(): CustomerDraft {
  return {
    id_type: 'cedula',
    id_number: '',
    first_name: '',
    apellido1: '',
    apellido2: '',
    date_of_birth: '',
    gender: '',
    marital_status: '',
    birth_place: '',
    nickname: '',
    phone: '',
    phone_whatsapp: false,
    alternate_phone: '',
    alternate_whatsapp: true,
    email: '',
    address_line1: '',
    sector: '',
    city: '',
    municipality: '',
    state: '',
    occupation: '',
    employer_name: '',
    employment_status: '',
    monthly_income: '',
    housing_type: '',
    work_phone: '',
    employment_start_date: '',
    supervisor_name: '',
    supervisor_phone: '',
    references: [emptyReference(), emptyReference()],
  };
}

/** Número que se envía a la API: con +1 por defecto (RD); vacío sigue vacío. */
export function toE164(value: string): string {
  const raw = value.trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return raw; // que el servidor diga qué le falta
}

/** Como se muestra: «+1 809-555-1234» (si ya trae + se deja). */
export function telVisible(value: string): string {
  const v = value.trim();
  if (!v) return '';
  return v.startsWith('+') ? v : `+1 ${v}`;
}

export function idNumberForApi(draft: Pick<CustomerDraft, 'id_type' | 'id_number'>): string {
  return draft.id_type === 'passport' ? draft.id_number.trim().toUpperCase() : cleanIDNumber(draft.id_number);
}

/** «25,000.50» → 25000.5. Sólo dígitos, «,», «.» y espacios; otra cosa («-5000», «5k») → undefined. */
export function parseMoney(value: string): number | undefined {
  const raw = value.trim();
  if (!raw || /[^\d.,\s]/.test(raw)) return undefined;
  const clean = raw.replace(/[,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(clean)) return undefined;
  const n = Number(clean);
  return Number.isFinite(n) ? n : undefined;
}

const PHONE_DIGITS = /^\+?\d[\d\s()-]{6,}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function referenceIsEmpty(r: ReferenceDraft) {
  return !r.full_name.trim() && !r.phone.trim() && !r.relationship;
}

/** Errores del paso (base 0) en mensajes cortos; vacío = se puede seguir. */
export function validateStep(step: number, d: CustomerDraft): Record<string, string> {
  const e: Record<string, string> = {};
  if (step === 0) {
    if (!d.id_number.trim()) e.id_number = 'Escriba el número de identificación.';
    else {
      const r = validateDominicanID(idNumberForApi(d), d.id_type);
      if (!r.valid) e.id_number = r.message;
    }
  }
  if (step === 1) {
    if (d.first_name.trim().length < 2) e.first_name = 'Escriba los nombres.';
    if (d.apellido1.trim().length < 2) e.apellido1 = 'Escriba el primer apellido.';
    if (!d.date_of_birth) e.date_of_birth = 'Indique la fecha de nacimiento.';
    if (!d.phone.trim()) e.phone = 'Escriba un teléfono.';
    else if (!PHONE_DIGITS.test(d.phone.trim())) e.phone = 'Revise el número (ej.: 809-555-1234).';
    if (d.alternate_phone.trim() && !PHONE_DIGITS.test(d.alternate_phone.trim())) {
      e.alternate_phone = 'Revise el número (ej.: 829-555-1234).';
    }
    if (d.email.trim() && !EMAIL_RE.test(d.email.trim())) e.email = 'Revise el email (ej.: nombre@correo.com).';
    if (d.address_line1.trim().length < 5) e.address_line1 = 'Escriba la dirección actual.';
    if (d.city.trim().length < 2) e.city = 'Escriba la ciudad.';
    if (!d.state) e.state = 'Elija la provincia.';
  }
  if (step === 2) {
    if (d.monthly_income.trim() && parseMoney(d.monthly_income) === undefined) {
      e.monthly_income = 'Escriba sólo el monto (ej.: 25,000.00).';
    }
    if (d.work_phone.trim() && !PHONE_DIGITS.test(d.work_phone.trim())) e.work_phone = 'Revise el número.';
    if (d.supervisor_phone.trim() && !PHONE_DIGITS.test(d.supervisor_phone.trim())) {
      e.supervisor_phone = 'Revise el número.';
    }
  }
  if (step === 3) {
    d.references.forEach((r, i) => {
      if (referenceIsEmpty(r)) return;
      if (r.full_name.trim().length < 2) e[`ref-${i}-full_name`] = 'Escriba el nombre.';
      if (!r.phone.trim()) e[`ref-${i}-phone`] = 'Escriba el teléfono.';
      else if (!PHONE_DIGITS.test(r.phone.trim())) e[`ref-${i}-phone`] = 'Revise el número.';
      if (!r.relationship) e[`ref-${i}-relationship`] = 'Elija la relación.';
    });
  }
  return e;
}

/** Referencias escritas (las filas vacías no cuentan). */
export function filledReferences(d: CustomerDraft): ReferenceDraft[] {
  return d.references.filter((r) => !referenceIsEmpty(r));
}

/** Cuerpo de POST /customers/: sin "" (los opcionales vacíos no viajan). */
export function buildCustomerPayload(d: CustomerDraft): Partial<Customer> {
  return cleanPayload({
    id_type: d.id_type,
    id_number: idNumberForApi(d),
    first_name: d.first_name.trim(),
    last_name: [d.apellido1.trim(), d.apellido2.trim()].filter(Boolean).join(' '),
    date_of_birth: d.date_of_birth,
    gender: (d.gender || undefined) as Customer['gender'],
    marital_status: (d.marital_status || undefined) as Customer['marital_status'],
    birth_place: d.birth_place.trim(),
    nickname: d.nickname.trim(),
    phone: toE164(d.phone),
    alternate_phone: toE164(d.alternate_phone),
    email: d.email.trim(),
    address_line1: d.address_line1.trim(),
    sector: d.sector.trim(),
    city: d.city.trim(),
    municipality: d.municipality.trim(),
    state: d.state,
    occupation: d.occupation.trim(),
    employer_name: d.employer_name.trim(),
    employment_status: (d.employment_status || undefined) as Customer['employment_status'],
    employment_start_date: d.employment_start_date,
    monthly_income: parseMoney(d.monthly_income),
    housing_type: (d.housing_type || undefined) as Customer['housing_type'],
    supervisor_name: d.supervisor_name.trim(),
    supervisor_phone: toE164(d.supervisor_phone),
  }) as Partial<Customer>;
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** «1988-03-12» → «12 · mar · 1988». */
export function fechaCorta(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])} · ${MESES[Number(m[2]) - 1] ?? m[2]} · ${m[1]}`;
}

/** «26 sep 2026»: para columnas de tabla, donde los separadores «·» ensanchan la columna. */
export function fechaTabla(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])} ${MESES[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

export function labelOf<T extends string>(options: readonly { value: T; label: string }[], value: string): string {
  return options.find((o) => o.value === value)?.label ?? '';
}

/** «a», «a ni b», «a, b ni c». */
export function listaNi(partes: string[]): string {
  if (partes.length <= 1) return partes[0] ?? '';
  return `${partes.slice(0, -1).join(', ')} ni ${partes[partes.length - 1]}`;
}
