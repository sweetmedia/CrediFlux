import { useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import Image from '@/components/ui/image';
import Link from '@/lib/navigation/link';
import { useConstructoraMutation, useProjectsSummary } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { CURRENCY_LABELS, PROJECT_STATUS_LABELS } from '@/lib/constructora/labels';
import { constructoraError } from '@/lib/constructora/errors';
import type { Currency, Project, ProjectStatus } from '@/types/constructora';

/**
 * Alta y edición de un proyecto (multipart, por la foto). Sólo lleva lo que edita quien tiene
 * `constructora.projects.manage`: los campos de `PROJECT_SETTINGS_FIELDS` (publicación, avisos,
 * comisión) nunca se mandan desde aquí; el servidor no los toca en una edición.
 */
interface ProjectFormProps {
  project?: Project;
  onSaved: (project: Project) => void;
}

interface Values {
  name: string;
  code: string;
  location: string;
  currency: Currency;
  status: ProjectStatus;
  delivery_date: string;
  default_initial_pct: string;
  default_reservation: string;
  default_signing: string;
  default_installments: string;
  base_price: string;
  price_per_floor: string;
  min_installment: string;
}

type FieldName = keyof Values | 'photo';
const FIELDS: FieldName[] = [
  'name', 'code', 'location', 'currency', 'status', 'delivery_date', 'photo', 'default_initial_pct',
  'default_reservation', 'default_signing', 'default_installments', 'base_price', 'price_per_floor', 'min_installment',
];

const trimZeros = (v: string) => v.replace(/\.00$/, '');

function initial(p?: Project): Values {
  return {
    name: p?.name ?? '',
    code: p?.code ?? '',
    location: p?.location ?? '',
    currency: p?.currency ?? 'USD',
    status: p?.status ?? 'planificado',
    delivery_date: p?.delivery_date ?? '',
    default_initial_pct: trimZeros(p?.default_initial_pct ?? '25'),
    default_reservation: p?.default_reservation ?? '1000.00',
    default_signing: p?.default_signing ?? '2000.00',
    default_installments: String(p?.default_installments ?? 40),
    base_price: p?.base_price ?? '',
    price_per_floor: p?.price_per_floor ?? '',
    min_installment: p?.min_installment ?? '',
  };
}

function fieldErrors(err: unknown): Partial<Record<FieldName, string>> {
  const data = (err as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (data?.status !== 400 || !data.data || typeof data.data !== 'object' || Array.isArray(data.data)) return {};
  const out: Partial<Record<FieldName, string>> = {};
  for (const name of FIELDS) {
    const raw = (data.data as Record<string, unknown>)[name];
    const text = Array.isArray(raw) ? raw[0] : raw;
    if (typeof text === 'string' && text) out[name] = text;
  }
  return out;
}

function FieldRow({ id, label, error, hint, className, children }: {
  id: string; label: string; error?: string; hint?: string; className?: string;
  children: (props: { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) => ReactNode;
}) {
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [hint && hintId, error && errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={`cf-field ${className ?? ''}`}>
      <label className="cf-label" htmlFor={id}>{label}</label>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy })}
      {hint && <div className="cf-hint" id={hintId}>{hint}</div>}
      {error && <p className="cf-error" id={errorId} role="alert">{error}</p>}
    </div>
  );
}

export function ProjectForm({ project, onSaved }: ProjectFormProps) {
  const [values, setValues] = useState<Values>(() => initial(project));
  const [photo, setPhoto] = useState<File | null>(null);
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [general, setGeneral] = useState<string | null>(null);

  const summary = useProjectsSummary({ enabled: !!project });
  const hasUnits = !!project && (summary.isPending || (summary.data?.find((r) => r.project === project.id)?.units.total ?? 0) > 0);

  const save = useConstructoraMutation((body: FormData) => constructoraAPI.saveProject(project?.id ?? null, body));

  const set = (name: keyof Values) => (e: { target: { value: string } }) =>
    setValues((v) => ({ ...v, [name]: e.target.value }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const missing: Partial<Record<FieldName, string>> = {};
    if (!values.name.trim()) missing.name = 'Indica el nombre del proyecto.';
    if (!values.code.trim()) missing.code = 'Indica el código del proyecto.';
    setErrors(missing);
    setGeneral(null);
    if (Object.keys(missing).length) return;

    const body = new FormData();
    body.append('name', values.name.trim());
    body.append('code', values.code.trim().toUpperCase());
    body.append('location', values.location.trim());
    if (!hasUnits) body.append('currency', values.currency);
    body.append('status', values.status);
    body.append('delivery_date', values.delivery_date);
    body.append('default_initial_pct', values.default_initial_pct);
    body.append('default_reservation', values.default_reservation);
    body.append('default_signing', values.default_signing);
    body.append('default_installments', values.default_installments);
    body.append('base_price', values.base_price);
    body.append('price_per_floor', values.price_per_floor);
    body.append('min_installment', values.min_installment);
    if (photo) body.append('photo', photo);

    save.mutate(body, {
      onSuccess: (saved) => onSaved(saved),
      onError: (err) => {
        const byField = fieldErrors(err);
        setErrors(byField);
        if (Object.keys(byField).length === 0) setGeneral(constructoraError(err, 'No se pudo guardar el proyecto.'));
      },
    });
  }

  const e = errors;
  return (
    <form onSubmit={submit} noValidate className="max-w-3xl">
      {general && (
        <Alert variant="destructive" className="mb-6" role="alert">
          <AlertDescription>{general}</AlertDescription>
        </Alert>
      )}

      <section className="cf-sec" style={{ paddingTop: 0 }}>
        <div className="cf-sec__head"><div className="cf-sec__eyebrow">01</div><h2 className="cf-sec__title">El proyecto</h2></div>
        <div className="grid grid-cols-2 gap-x-8 gap-y-6">
          <FieldRow id="project-name" label="Nombre" error={e.name} className="col-span-2">
            {(p) => <input {...p} className="cf-input cf-input--large" value={values.name} onChange={set('name')} />}
          </FieldRow>
          <FieldRow id="project-code" label="Código" error={e.code} hint="Hasta 10 letras o números; es único en la empresa">
            {(p) => <input {...p} className="cf-input cf-input--mono" maxLength={10} value={values.code} onChange={set('code')} />}
          </FieldRow>
          <FieldRow id="project-location" label="Ubicación" error={e.location}>
            {(p) => <input {...p} className="cf-input" value={values.location} onChange={set('location')} />}
          </FieldRow>
          <FieldRow
            id="project-currency" label="Moneda" error={e.currency}
            hint={hasUnits ? 'La moneda no se puede cambiar: el proyecto ya tiene unidades.' : 'Los pagos pueden llegar en la otra moneda'}
          >
            {(p) => (
              <select {...p} className="cf-select-line" disabled={hasUnits} value={values.currency} onChange={set('currency')}>
                {(Object.keys(CURRENCY_LABELS) as Currency[]).map((c) => <option key={c} value={c}>{CURRENCY_LABELS[c]}</option>)}
              </select>
            )}
          </FieldRow>
          <FieldRow id="project-status" label="Estado" error={e.status}>
            {(p) => (
              <select {...p} className="cf-select-line" value={values.status} onChange={set('status')}>
                {(Object.keys(PROJECT_STATUS_LABELS) as ProjectStatus[]).map((s) => <option key={s} value={s}>{PROJECT_STATUS_LABELS[s]}</option>)}
              </select>
            )}
          </FieldRow>
          <FieldRow id="project-delivery" label="Entrega estimada" error={e.delivery_date}>
            {(p) => <input {...p} type="date" className="cf-input cf-input--mono" value={values.delivery_date} onChange={set('delivery_date')} />}
          </FieldRow>
        </div>
      </section>

      <section className="cf-sec">
        <div className="cf-sec__head">
          <div className="cf-sec__eyebrow">02</div><h2 className="cf-sec__title">Foto</h2>
          <p className="cf-sec__desc">La portada identifica el proyecto en toda la app y en la página pública.</p>
        </div>
        <div className="flex items-end gap-6">
          {project?.photo && !photo && (
            <Image src={project.photo} alt={`Foto de ${project.name}`} className="h-[88px] w-[117px] rounded object-cover" />
          )}
          <FieldRow id="project-photo" label="Foto del proyecto" error={e.photo} hint="JPG o PNG">
            {(p) => <input {...p} type="file" accept="image/*" onChange={(ev) => setPhoto(ev.target.files?.[0] ?? null)} />}
          </FieldRow>
        </div>
      </section>

      <section className="cf-sec">
        <div className="cf-sec__head">
          <div className="cf-sec__eyebrow">03</div><h2 className="cf-sec__title">Plan de pagos por defecto</h2>
          <p className="cf-sec__desc">Se propone en cada venta nueva; el vendedor lo ajusta con el cliente.</p>
        </div>
        <div className="grid grid-cols-2 gap-x-8 gap-y-6 sm:grid-cols-3">
          <FieldRow id="project-initial" label="Inicial (%)" error={e.default_initial_pct}>
            {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={values.default_initial_pct} onChange={set('default_initial_pct')} />}
          </FieldRow>
          <FieldRow id="project-reservation" label="Separación" error={e.default_reservation}>
            {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={values.default_reservation} onChange={set('default_reservation')} />}
          </FieldRow>
          <FieldRow id="project-signing" label="Firma" error={e.default_signing}>
            {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={values.default_signing} onChange={set('default_signing')} />}
          </FieldRow>
          <FieldRow id="project-installments" label="Cuotas" error={e.default_installments}>
            {(p) => <input {...p} inputMode="numeric" className="cf-input cf-input--mono" value={values.default_installments} onChange={set('default_installments')} />}
          </FieldRow>
          <FieldRow id="project-min-installment" label="Cuota mínima" error={e.min_installment} hint="Opcional">
            {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={values.min_installment} onChange={set('min_installment')} />}
          </FieldRow>
        </div>
      </section>

      <section className="cf-sec" style={{ borderBottom: 0 }}>
        <div className="cf-sec__head">
          <div className="cf-sec__eyebrow">04</div><h2 className="cf-sec__title">Precios</h2>
          <p className="cf-sec__desc">El precio de una unidad nueva es el precio base más el precio por piso por cada piso sobre el primero.</p>
        </div>
        <div className="grid grid-cols-2 gap-x-8 gap-y-6">
          <FieldRow id="project-base-price" label="Precio base" error={e.base_price} hint="Opcional">
            {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={values.base_price} onChange={set('base_price')} />}
          </FieldRow>
          <FieldRow id="project-price-per-floor" label="Precio por piso" error={e.price_per_floor} hint="Opcional">
            {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={values.price_per_floor} onChange={set('price_per_floor')} />}
          </FieldRow>
        </div>
      </section>

      <div className="mt-8 flex items-center gap-3">
        <button type="submit" className="cf-btn cf-btn--primary" disabled={save.isPending}>
          {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {save.isPending ? 'Guardando…' : project ? 'Guardar cambios' : 'Crear proyecto'}
        </button>
        <Link href="/constructora/projects" className="cf-btn cf-btn--secondary">Cancelar</Link>
      </div>
    </form>
  );
}
