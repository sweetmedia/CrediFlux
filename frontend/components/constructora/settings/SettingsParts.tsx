import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';

/** Marco de una sección de la página (`cf-sec`): región con nombre, título y descripción. */
export function SettingsSection({ id, eyebrow, title, description, children }: {
  id: string; eyebrow: string; title: string; description?: ReactNode; children: ReactNode;
}) {
  return (
    <section className="cf-sec" aria-labelledby={`${id}-t`}>
      <div className="cf-sec__head">
        <div className="cf-sec__eyebrow">{eyebrow}</div>
        <h2 className="cf-sec__title" id={`${id}-t`}>{title}</h2>
        {description && <p className="cf-sec__desc">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** Interruptor del DS con título, pista y, si hace falta, un texto extra bajo la pista. */
export function ToggleRow({ id, label, hint, note, checked, onChange, disabled, badge }: {
  id: string; label: string; hint?: ReactNode; note?: ReactNode; checked: boolean; onChange?: (checked: boolean) => void;
  disabled?: boolean; badge?: string;
}) {
  const hintId = `${id}-hint`;
  return (
    <div className="flex items-start gap-4 border-b border-forest-900/[0.06] py-3 last:border-b-0">
      <div className="flex-1">
        <span className="font-medium text-forest-900">{label}</span>
        {badge && <span className="cf-badge ml-2">{badge}</span>}
        {hint && <span id={hintId} className="block text-[12px] text-sage-600">{hint}</span>}
        {note && <span className="mt-1 block text-[12px] text-forest-900" role="note">{note}</span>}
      </div>
      <label className="cf-toggle">
        <input
          id={id}
          type="checkbox"
          aria-label={label}
          aria-describedby={hint ? hintId : undefined}
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange?.(e.target.checked)}
        />
        <span className="cf-toggle__track" />
      </label>
    </div>
  );
}

/** Botón de guardar de una sección: apagado sin cambios o mientras guarda. */
export function SaveButton({ dirty, pending, onClick, label = 'Guardar cambios' }: {
  dirty: boolean; pending: boolean; onClick: () => void; label?: string;
}) {
  return (
    <button type="button" className="cf-btn cf-btn--primary" disabled={!dirty || pending} onClick={onClick}>
      {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
      {pending ? 'Guardando…' : label}
    </button>
  );
}
