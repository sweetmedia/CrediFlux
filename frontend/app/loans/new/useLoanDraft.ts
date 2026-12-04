/**
 * Borrador de la solicitud en localStorage (`cf:loan-draft:<tenant>`).
 * Todo acceso al storage va en try/catch: sin storage (modo privado, bloqueado)
 * el asistente funciona igual, sólo que no recuerda nada.
 */
import { useCallback, useEffect, useState } from 'react';
import type { LoanDraft } from './schema';

export interface StoredLoanDraft {
  form: LoanDraft;
  /** Paso (base 0) donde se quedó. */
  step: number;
  savedAt: string;
}

export const draftKey = (tenant: string) => `cf:loan-draft:${tenant}`;

function read(key: string): StoredLoanDraft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredLoanDraft;
    return parsed && typeof parsed === 'object' && parsed.form ? parsed : null;
  } catch {
    return null;
  }
}

/** Las fotos (File) no se pueden guardar: se quitan. */
function serializable(form: LoanDraft): LoanDraft {
  return { ...form, collaterals: form.collaterals.map((c) => ({ ...c, photo: null })) };
}

export function useLoanDraft(tenant: string) {
  const key = draftKey(tenant);
  const [draft, setDraft] = useState<StoredLoanDraft | null>(() => read(key));
  // La sesión (y con ella el tenant) puede llegar después del primer render.
  useEffect(() => setDraft(read(key)), [key]);

  const save = useCallback(
    (partial: Partial<StoredLoanDraft>) => {
      const prev = read(key);
      const next: StoredLoanDraft = {
        form: serializable(partial.form ?? prev?.form ?? ({} as LoanDraft)),
        step: partial.step ?? prev?.step ?? 0,
        savedAt: new Date().toISOString(),
      };
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // sin storage: el borrador sólo vive en la página
      }
      setDraft(next);
      return next;
    },
    [key],
  );

  const discard = useCallback(() => {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // nada que borrar
    }
    setDraft(null);
  }, [key]);

  return { draft, save, discard };
}
