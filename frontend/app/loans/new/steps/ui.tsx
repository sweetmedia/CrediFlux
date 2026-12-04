import type { ReactNode } from 'react';
import type { LoanDraft, LoanPolicy } from '../schema';

export { Field, fieldA11y, Prefixed } from '@/app/customers/new/steps/ui';

/** Lo que cada paso recibe del asistente. */
export interface LoanStepProps {
  draft: LoanDraft;
  set: <K extends keyof LoanDraft>(key: K, value: LoanDraft[K]) => void;
  /** Mensaje por campo (los del servidor ya traen «Etiqueta: mensaje»). */
  errors: Record<string, string>;
  policy: LoanPolicy | null;
  disabled?: boolean;
}

export function SecHead({ n, title, desc, optional }: { n: number; title: string; desc: ReactNode; optional?: boolean }) {
  return (
    <div className="cf-sec__head" style={{ marginBottom: 24 }}>
      <div className="cf-sec__eyebrow">
        Paso {String(n).padStart(2, '0')}
        {optional ? ' · opcional' : ''}
      </div>
      <h2 className="cf-sec__title">{title}</h2>
      <p className="cf-sec__desc">{desc}</p>
    </div>
  );
}

export function iniciales(nombre: string): string {
  return nombre
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');
}

/** Error de un grupo (radios) sin input propio. */
export function GroupError({ id, error }: { id: string; error?: string }) {
  return error ? (
    <p id={`${id}-error`} className="cf-error mt-2">
      {error}
    </p>
  ) : null;
}
