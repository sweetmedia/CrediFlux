import { useRef, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { FieldRow } from '@/components/constructora/FieldRow';
import { publicAPI, PublicApiError, type PublicInquiryBody } from '@/lib/api/constructora-public';
import { inquiryErrorsFrom, validateInquiry, type InquiryErrors } from '@/lib/constructora/public-inquiry';
import { INVALID_LINK, rateLimitedMessage } from '@/lib/constructora/public-messages';

const EMPTY = { name: '', phone: '', email: '', message: '' };

/** Texto del aviso general según el estado de la respuesta. */
function generalMessage(status: number, retryAfter: number | null): string {
  if (status === 429) return rateLimitedMessage(retryAfter);
  if (status === 401) return INVALID_LINK;
  if (status === 404) return 'Este proyecto ya no está disponible.';
  if (status === 0) return 'No se pudo conectar. Revise su conexión e intente de nuevo.';
  return 'No se pudo enviar la solicitud. Intente más tarde.';
}

/**
 * Solicitud de información. Incluye el campo trampa `website` (fuera de pantalla, sin tabulador
 * ni autocompletado, siempre enviado: vacío si lo llenó una persona). Un `useRef` impide el doble
 * envío aunque el segundo `submit` llegue antes de que React pinte el botón deshabilitado.
 */
export function InquiryForm({ apiKey, projectCode, unitId, unitLabel }: {
  apiKey: string; projectCode: string; unitId: string | null; unitLabel: string | null;
}) {
  const [values, setValues] = useState(EMPTY);
  const [trap, setTrap] = useState('');
  const [errors, setErrors] = useState<InquiryErrors>({});
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const sending = useRef(false);

  const set = (field: keyof typeof EMPTY) => (e: { target: { value: string } }) =>
    setValues((v) => ({ ...v, [field]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (sending.current) return;
    const found = validateInquiry(values);
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    sending.current = true;
    setPending(true);
    const body: PublicInquiryBody = {
      name: values.name.replace(/\s+/g, ' ').trim(),
      phone: values.phone.trim(),
      email: values.email.trim(),
      message: values.message.trim(),
      website: trap,
      ...(unitId ? { unit: unitId } : {}),
    };
    try {
      await publicAPI.inquire(apiKey, projectCode, body);
      setSent(true);
      setValues(EMPTY);
    } catch (err) {
      const status = err instanceof PublicApiError ? err.status : 0;
      const fromServer = status === 400 && err instanceof PublicApiError ? inquiryErrorsFrom(err.data) : {};
      setErrors(Object.keys(fromServer).length > 0 ? fromServer : { general: generalMessage(status, err instanceof PublicApiError ? err.retryAfter : null) });
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  if (sent) {
    return (
      <div className="cf-card p-5" role="status">
        <p className="font-display text-[18px] font-semibold text-forest-900">Gracias. Recibimos su solicitud.</p>
        <p className="mt-1 text-[13px] text-sage-600">Le contactaremos pronto.</p>
        <button type="button" className="cf-btn cf-btn--secondary mt-4" onClick={() => setSent(false)}>
          Hacer otra solicitud
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="cf-card space-y-4 p-5" aria-label="Solicitud de información">
      <div>
        <h2 className="font-display text-[18px] font-semibold text-forest-900">Pida información</h2>
        <p className="mt-1 text-[13px] text-sage-600">
          {unitLabel ? `Unidad elegida: ${unitLabel}` : 'Sobre el proyecto. Elija una unidad en el mapa si le interesa una en particular.'}
        </p>
      </div>
      {errors.general && <p className="cf-error" role="alert">{errors.general}</p>}
      <FieldRow id="inq-name" label="Nombre" error={errors.name}>
        {(p) => <input {...p} className="cf-input" maxLength={150} autoComplete="name" value={values.name} onChange={set('name')} />}
      </FieldRow>
      <FieldRow id="inq-phone" label="Teléfono" error={errors.phone}>
        {(p) => <input {...p} type="tel" inputMode="tel" className="cf-input cf-input--mono" maxLength={30} autoComplete="tel" value={values.phone} onChange={set('phone')} />}
      </FieldRow>
      <FieldRow id="inq-email" label="Correo" error={errors.email} hint="Con el teléfono o el correo basta.">
        {(p) => <input {...p} type="email" className="cf-input" maxLength={254} autoComplete="email" value={values.email} onChange={set('email')} />}
      </FieldRow>
      <FieldRow id="inq-message" label="Mensaje" error={errors.message} hint="Opcional">
        {(p) => <textarea {...p} rows={3} className="cf-input" maxLength={1000} value={values.message} onChange={set('message')} />}
      </FieldRow>
      {/* Campo trampa: las personas no lo ven ni lo alcanzan; los robots que llenan todo, sí. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
        <label>
          No llene este campo
          <input
            name="website" tabIndex={-1} autoComplete="off" data-lpignore="true" data-1p-ignore="true" data-form-type="other"
            value={trap} onChange={(e) => setTrap(e.target.value)} />
        </label>
      </div>
      <button type="submit" className="cf-btn cf-btn--primary w-full justify-center" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {pending ? 'Enviando…' : 'Enviar solicitud'}
      </button>
    </form>
  );
}
