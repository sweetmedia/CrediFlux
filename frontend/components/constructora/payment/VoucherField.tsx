import { useRef } from 'react';
import { FieldRow } from '@/components/constructora/FieldRow';

interface VoucherFieldProps {
  file: File | null;
  onChange: (file: File | null) => void;
  /** Error de cliente (extensión, tamaño) o del servidor (`comprobante_invalido`). */
  error?: string | null;
  hint?: string;
}

/** Comprobante opcional (PDF o foto, hasta 10 MB). La validación vive en `validateVoucher`; aquí sólo se elige. */
export function VoucherField({ file, onChange, error, hint }: VoucherFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="mt-5">
      <FieldRow id="pay-voucher" label="Comprobante" error={error ?? undefined} hint={hint ?? 'PDF o foto, hasta 10 MB. Es opcional.'}>
        {(p) => (
          <div className="flex items-center gap-3 rounded border border-dashed border-forest-900/25 px-4 py-3 text-[13px]">
            <input
              {...p} ref={input} type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
              className="min-w-0 flex-1 text-[13px]" onChange={(e) => onChange(e.target.files?.[0] ?? null)}
            />
            {file && (
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => { if (input.current) input.current.value = ''; onChange(null); }}>
                Quitar
              </button>
            )}
          </div>
        )}
      </FieldRow>
    </div>
  );
}
