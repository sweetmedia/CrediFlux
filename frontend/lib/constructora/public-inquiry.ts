/** Validación de la solicitud pública: las mismas reglas que `PublicInquirySerializer` del servidor. */
export const INQUIRY_FIELDS = ['name', 'phone', 'email', 'message'] as const;
export type InquiryField = (typeof INQUIRY_FIELDS)[number];
export type InquiryErrors = Partial<Record<InquiryField | 'general', string>>;

export interface InquiryValues {
  name: string;
  phone: string;
  email: string;
  message: string;
}

const NAME_MAX = 150;
const PHONE_MAX = 30;
const EMAIL_MAX = 254;
const MESSAGE_MAX = 1000;
const PHONE_CHARS = /^[0-9+()\- ]+$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const PHONE_OR_EMAIL = 'Indique un teléfono o un correo.';

export function validateInquiry(values: InquiryValues): InquiryErrors {
  const errors: InquiryErrors = {};
  const name = values.name.replace(/\s+/g, ' ').trim();
  const phone = values.phone.trim();
  const email = values.email.trim();

  if (!name) errors.name = 'Indique el nombre.';
  else if (name.length > NAME_MAX) errors.name = `El nombre admite hasta ${NAME_MAX} caracteres.`;

  if (phone) {
    const digits = (phone.match(/\d/g) ?? []).length;
    if (phone.length > PHONE_MAX) errors.phone = `El teléfono admite hasta ${PHONE_MAX} caracteres.`;
    else if (!PHONE_CHARS.test(phone) || digits < 7) {
      errors.phone = 'Teléfono inválido: use dígitos, +, espacios, guiones o paréntesis (al menos 7 dígitos).';
    }
  }

  if (email && (!EMAIL.test(email) || email.length > EMAIL_MAX)) errors.email = 'Correo inválido.';

  if (!phone && !email) errors.phone = PHONE_OR_EMAIL;

  if (values.message.trim().length > MESSAGE_MAX) errors.message = `El mensaje admite hasta ${MESSAGE_MAX} caracteres.`;
  return errors;
}

const first = (raw: unknown): string | undefined => {
  const text = Array.isArray(raw) ? raw[0] : raw;
  return typeof text === 'string' && text ? text : undefined;
};

/** Errores de un 400 del servidor: bajo su campo; `detail` (y `unit`) como aviso general. */
export function inquiryErrorsFrom(data: unknown): InquiryErrors {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const body = data as Record<string, unknown>;
  const out: InquiryErrors = {};
  for (const field of INQUIRY_FIELDS) {
    const text = first(body[field]);
    if (text) out[field] = text;
  }
  const general = first(body.detail) ?? first(body.unit) ?? first(body.non_field_errors);
  if (general) out.general = general;
  return out;
}
