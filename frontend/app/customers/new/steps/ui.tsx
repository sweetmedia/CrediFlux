import type { ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Lock } from 'lucide-react';
import type { CustomerDraft } from '../schema';

/** Lo que cada paso recibe del asistente. */
export interface StepProps {
  draft: CustomerDraft;
  set: <K extends keyof CustomerDraft>(key: K, value: CustomerDraft[K]) => void;
  /** Mensaje por campo (los del servidor ya traen «Etiqueta: mensaje»). */
  errors: Record<string, string>;
  /** Campos que vienen del padrón y no se pueden cambiar. */
  locked: ReadonlySet<string>;
  disabled?: boolean;
}

/** Props de accesibilidad de un control con su error/ayuda. */
export function fieldA11y(id: string, error?: string, hint?: string) {
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy } as const;
}

interface FieldProps {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  locked?: boolean;
  className?: string;
  children: ReactNode;
}

export function Field({ id, label, error, hint, locked, className, children }: FieldProps) {
  return (
    <div className={`cf-field ${className ?? ''}`}>
      <label htmlFor={id} className="cf-label flex items-center gap-1.5">
        {label}
        {locked ? <Lock aria-hidden="true" className="h-3 w-3 text-sage-500" /> : null}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="cf-error">{error}</p>
      ) : hint ? (
        <p id={`${id}-hint`} className="cf-hint">{hint}</p>
      ) : null}
    </div>
  );
}

export function StepHeading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-8">
      <h2 className="font-display text-[20px] font-bold text-forest-900 mb-1">{title}</h2>
      {children}
    </div>
  );
}

export function Divider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 mb-5 mt-2">
      <span className="cf-eyebrow">{label}</span>
      <span className="flex-1 h-px bg-forest-900/[0.06]" />
    </div>
  );
}

interface StepActionsProps {
  onBack?: () => void;
  back?: ReactNode;
  nextLabel: string;
  onNext: () => void;
  nextDisabled?: boolean;
  nextIcon?: ReactNode;
}

export function StepActions({ onBack, back, nextLabel, onNext, nextDisabled, nextIcon }: StepActionsProps) {
  return (
    <div className="cf-rule-t flex flex-wrap items-center justify-between gap-3 pt-6 mt-8">
      {back ?? (
        <button type="button" className="cf-btn cf-btn--secondary cf-btn--lg" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
          Atrás
        </button>
      )}
      <button type="button" className="cf-btn cf-btn--primary cf-btn--lg" onClick={onNext} disabled={nextDisabled}>
        {nextIcon}
        {nextLabel}
        {nextIcon ? null : <ArrowRight aria-hidden="true" />}
      </button>
    </div>
  );
}

/** Grupo con prefijo fijo (+1, RD$) sobre un input de línea. */
export function Prefixed({ prefix, children }: { prefix: string; children: ReactNode }) {
  return (
    <div className="cf-input-group">
      <span className="cf-prefix" aria-hidden="true">{prefix}</span>
      {children}
    </div>
  );
}
