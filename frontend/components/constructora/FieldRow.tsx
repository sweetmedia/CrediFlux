import type { ReactNode } from 'react';

/** Campo del DS (`cf-field`): etiqueta, control, pista y error enlazados con `aria-describedby`. */
export function FieldRow({ id, label, error, hint, className, children }: {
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

/** Errores de campo de un 400 de DRF (`{campo: ['mensaje']}`): sólo los campos de `names`. */
export function fieldErrorsFrom<N extends string>(err: unknown, names: readonly N[]): Partial<Record<N, string>> {
  const res = (err as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (res?.status !== 400 || !res.data || typeof res.data !== 'object' || Array.isArray(res.data)) return {};
  const out: Partial<Record<N, string>> = {};
  for (const name of names) {
    const raw = (res.data as Record<string, unknown>)[name];
    const text = Array.isArray(raw) ? raw[0] : raw;
    if (typeof text === 'string' && text) out[name] = text;
  }
  return out;
}
