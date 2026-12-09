/**
 * Edición del cliente: el formulario como strings, qué cambió respecto a lo
 * guardado, el cuerpo del PATCH (sólo lo cambiado, nunca la cédula) y la
 * comparación con el padrón JCE.
 */
import type { Customer } from '@/types';
import type { CedulaLookupResult } from '@/lib/api/cedula';
import { cleanPayload } from '@/lib/forms/clean-payload';
import { CUSTOMER_LABELS, GENDER_OPTIONS, MARITAL_OPTIONS, fechaCorta, labelOf, parseMoney, toE164 } from '../../new/schema';
import { telRD } from '../../format';
import { simboloMoneda } from '@/lib/utils/currency';

export const EDIT_FIELDS = [
  'id_expiry_date',
  'first_name',
  'middle_name',
  'last_name',
  'nickname',
  'date_of_birth',
  'gender',
  'marital_status',
  'birth_place',
  'phone',
  'alternate_phone',
  'email',
  'address_line1',
  'address_line2',
  'sector',
  'city',
  'municipality',
  'state',
  'postal_code',
  'country',
  'employment_status',
  'employer_name',
  'occupation',
  'employment_start_date',
  'monthly_income',
  'housing_type',
  'supervisor_name',
  'supervisor_phone',
  'notes',
] as const;

export type EditField = (typeof EDIT_FIELDS)[number];
export type EditForm = Record<EditField, string>;

/** Sección (ancla) de cada campo, para la navegación lateral. */
export const SECTIONS = [
  { id: 'ce-id', label: 'Identidad y JCE', fields: ['id_expiry_date'] },
  {
    id: 'ce-per',
    label: 'Datos personales',
    fields: ['first_name', 'middle_name', 'last_name', 'nickname', 'date_of_birth', 'gender', 'marital_status', 'birth_place'],
  },
  { id: 'ce-con', label: 'Contacto', fields: ['phone', 'alternate_phone', 'email'] },
  { id: 'ce-dir', label: 'Dirección', fields: ['address_line1', 'address_line2', 'sector', 'city', 'municipality', 'state', 'postal_code', 'country'] },
  {
    id: 'ce-lab',
    label: 'Laboral y supervisor',
    fields: ['employment_status', 'employer_name', 'occupation', 'employment_start_date', 'monthly_income', 'housing_type', 'supervisor_name', 'supervisor_phone'],
  },
  { id: 'ce-not', label: 'Notas', fields: ['notes'] },
] as const satisfies readonly { id: string; label: string; fields: readonly EditField[] }[];

/** País: el modelo guarda el código ISO (por defecto «DO»). */
export const COUNTRY_OPTIONS = [
  { value: 'DO', label: 'República Dominicana' },
  { value: 'US', label: 'Estados Unidos' },
  { value: 'HT', label: 'Haití' },
  { value: 'PR', label: 'Puerto Rico' },
  { value: 'ES', label: 'España' },
  { value: 'VE', label: 'Venezuela' },
  { value: 'CO', label: 'Colombia' },
];

/** Etiquetas del formulario de edición (las de la API salen de CUSTOMER_LABELS). */
export const EDIT_LABELS: Record<EditField, string> = {
  ...(CUSTOMER_LABELS as Record<EditField, string>),
  first_name: 'Nombre',
  last_name: 'Apellidos',
  nickname: 'Apodo',
  phone: 'Teléfono',
  alternate_phone: 'Celular',
  address_line1: 'Dirección',
  address_line2: 'Dirección (línea 2)',
  country: 'País',
  employment_start_date: 'Trabaja ahí desde',
  supervisor_name: 'Supervisor inmediato',
  id_expiry_date: 'Vencimiento del documento',
  notes: 'Notas internas',
};

const PHONES: ReadonlySet<EditField> = new Set(['phone', 'alternate_phone', 'supervisor_phone']);
/** Campos que la API acepta en null; los demás opcionales se vacían con "". */
const NULLABLE: ReadonlySet<EditField> = new Set([
  'id_expiry_date',
  'middle_name',
  'address_line2',
  'gender',
  'alternate_phone',
  'employment_status',
  'employer_name',
  'occupation',
  'employment_start_date',
  'monthly_income',
  'notes',
]);
export const REQUIRED: ReadonlySet<EditField> = new Set(['first_name', 'last_name', 'date_of_birth', 'phone', 'address_line1', 'city', 'state', 'country']);

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));

export function formFromCustomer(c: Partial<Customer>): EditForm {
  const out = {} as EditForm;
  for (const f of EDIT_FIELDS) {
    const v = (c as Record<string, unknown>)[f];
    if (PHONES.has(f)) out[f] = telRD(str(v));
    else if (f === 'monthly_income') out[f] = v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    else if (f.endsWith('_date') || f === 'date_of_birth') out[f] = str(v).slice(0, 10);
    else out[f] = str(v);
  }
  return out;
}

function same(f: EditField, a: string, b: string): boolean {
  if (f === 'monthly_income') {
    const pa = parseMoney(a);
    const pb = parseMoney(b);
    return pa !== undefined || pb !== undefined ? pa === pb : a.trim() === b.trim();
  }
  if (PHONES.has(f)) return a.replace(/\D/g, '') === b.replace(/\D/g, '');
  return a.trim() === b.trim();
}

export function changedFields(original: EditForm, current: EditForm): EditField[] {
  return EDIT_FIELDS.filter((f) => !same(f, original[f], current[f]));
}

/** Errores del cliente antes de guardar (sólo de los campos tocados o requeridos). */
export function validateEdit(form: EditForm): Partial<Record<EditField, string>> {
  const e: Partial<Record<EditField, string>> = {};
  for (const f of REQUIRED) if (!form[f].trim()) e[f] = 'Este dato es obligatorio.';
  for (const f of PHONES) {
    const v = form[f].trim();
    if (v && !/^\+?\d[\d\s()-]{6,}$/.test(v)) e[f] = 'Revise el número (ej.: 809-555-1234).';
  }
  if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) e.email = 'Revise el email (ej.: nombre@correo.com).';
  if (form.monthly_income.trim() && parseMoney(form.monthly_income) === undefined) e.monthly_income = 'Escriba sólo el monto (ej.: 25,000.00).';
  return e;
}

/**
 * Cuerpo del PATCH: sólo lo que cambió, sin "" en lo que trae valor (cleanPayload).
 * Un dato borrado sí viaja: null si la API lo admite, "" si no. Nunca la cédula.
 */
export function buildPatch(original: EditForm, current: EditForm): Partial<Customer> {
  const values: Record<string, unknown> = {};
  const cleared: Record<string, unknown> = {};
  for (const f of changedFields(original, current)) {
    const raw = current[f].trim();
    if (!raw) {
      cleared[f] = NULLABLE.has(f) ? null : '';
      continue;
    }
    if (PHONES.has(f)) values[f] = toE164(raw);
    else if (f === 'monthly_income') values[f] = parseMoney(raw);
    else values[f] = raw;
  }
  const body = { ...cleanPayload(values), ...cleared } as Record<string, unknown>;
  delete body.id_number;
  delete body.id_type;
  return body as Partial<Customer>;
}

/** Texto de «Antes: …» para un campo cambiado. */
export function previousText(f: EditField, v: string, moneda = 'DOP'): string {
  if (!v.trim()) return 'vacío';
  if (f === 'gender') return labelOf(GENDER_OPTIONS, v) || v;
  if (f === 'marital_status') return labelOf(MARITAL_OPTIONS, v) || v;
  if (f === 'monthly_income') return `${simboloMoneda(moneda)} ${v}`;
  if (f.endsWith('_date') || f === 'date_of_birth') return fechaCorta(v);
  return v;
}

// ---- Padrón JCE ----

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

export interface PadronRow {
  key: string;
  label: string;
  ours: string;
  padron: string;
  matches: boolean;
  /** Campos del formulario que se reemplazan al usar el dato del padrón. */
  apply: Partial<EditForm>;
}

/** Datos del padrón comparados con el formulario (sólo los que el padrón trae). */
export function compareWithPadron(form: EditForm, p: CedulaLookupResult): PadronRow[] {
  const rows: PadronRow[] = [];
  const nombres = (p.nombres || [p.first_name, p.middle_name].filter(Boolean).join(' ')).trim();
  if (nombres) {
    const ours = [form.first_name, form.middle_name].filter((x) => x.trim()).join(' ');
    const first = p.first_name?.trim() || nombres;
    const middle = p.first_name?.trim() ? p.middle_name?.trim() ?? '' : '';
    rows.push({ key: 'nombres', label: 'Nombres', ours, padron: nombres, matches: norm(ours) === norm(nombres), apply: { first_name: first, middle_name: middle } });
  }
  const apellidos = [p.apellido1, p.apellido2].filter(Boolean).join(' ').trim() || (p.last_name ?? '').trim();
  if (apellidos) {
    rows.push({ key: 'apellidos', label: 'Apellidos', ours: form.last_name, padron: apellidos, matches: norm(form.last_name) === norm(apellidos), apply: { last_name: apellidos } });
  }
  const nac = (p.fecha_nacimiento ?? '').slice(0, 10);
  if (nac) {
    rows.push({
      key: 'nacimiento',
      label: 'Nacimiento',
      ours: form.date_of_birth ? fechaCorta(form.date_of_birth) : '',
      padron: fechaCorta(nac),
      matches: form.date_of_birth === nac,
      apply: { date_of_birth: nac },
    });
  }
  if (p.sexo === 'M' || p.sexo === 'F') {
    rows.push({
      key: 'sexo',
      label: 'Sexo',
      ours: labelOf(GENDER_OPTIONS, form.gender),
      padron: labelOf(GENDER_OPTIONS, p.sexo),
      matches: form.gender === p.sexo,
      apply: { gender: p.sexo },
    });
  }
  if (p.estado_civil && MARITAL_OPTIONS.some((o) => o.value === p.estado_civil)) {
    rows.push({
      key: 'estado_civil',
      label: 'Estado civil',
      ours: labelOf(MARITAL_OPTIONS, form.marital_status),
      padron: labelOf(MARITAL_OPTIONS, p.estado_civil),
      matches: form.marital_status === p.estado_civil,
      apply: { marital_status: p.estado_civil },
    });
  }
  const lugar = (p.lugar_nacimiento ?? '').trim();
  if (lugar) {
    rows.push({ key: 'lugar', label: 'Lugar de nacimiento', ours: form.birth_place, padron: lugar, matches: norm(form.birth_place) === norm(lugar), apply: { birth_place: lugar } });
  }
  return rows;
}
