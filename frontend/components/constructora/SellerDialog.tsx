import { useRef, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldRow, fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { SellerPhotoField } from '@/components/constructora/SellerPhotoField';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import type { Seller, SellerBody, SellerKind } from '@/types/constructora';

/** Ficha del vendedor (tipo, documento, contacto, cuenta y notas): el PUT la reemplaza entera. */
const FIELDS = ['kind', 'notes', 'email', 'id_type', 'id_number', 'phone', 'address', 'bank_name', 'bank_account_type', 'bank_account_number'] as const;
export const ID_LABELS: Record<string, string> = { cedula: 'Cédula', rnc: 'RNC', passport: 'Pasaporte' };

function bodyOf(seller: Seller): SellerBody {
  return {
    kind: seller.kind, notes: seller.notes, email: seller.email, id_type: seller.id_type, id_number: seller.id_number, phone: seller.phone,
    address: seller.address, bank_name: seller.bank_name, bank_account_type: seller.bank_account_type,
    bank_account_number: seller.bank_account_number,
  };
}

export function SellerDialog({ seller, onClose }: { seller: Seller; onClose: () => void }) {
  const [form, setForm] = useState<SellerBody>(() => bodyOf(seller));
  const [errors, setErrors] = useState<Partial<Record<(typeof FIELDS)[number], string>>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const busy = useRef(false);
  const save = useConstructoraMutation((body: SellerBody) => constructoraAPI.putSeller(seller.id, body));
  const set = <K extends keyof SellerBody>(key: K, value: SellerBody[K]) => setForm((f) => ({ ...f, [key]: value }));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setErrors({});
    setGeneral(null);
    const body = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()])) as SellerBody;
    save.mutate(body, {
      onSuccess: () => { toast.success('Vendedor actualizado'); onClose(); },
      onError: (err) => {
        const byField = fieldErrorsFrom(err, FIELDS);
        setErrors(byField);
        if (Object.keys(byField).length === 0) setGeneral(constructoraError(err, 'No se pudo guardar el vendedor.'));
      },
      onSettled: () => { busy.current = false; },
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{seller.name}</DialogTitle>
          <DialogDescription>
            Ficha del vendedor. Su documento, contacto y cuenta salen en el comprobante de la comisión. Un vendedor externo cobra su comisión aparte de la oficina.
          </DialogDescription>
        </DialogHeader>
        <SellerPhotoField seller={seller} />
        <form onSubmit={submit} noValidate className="space-y-6">
          {general && <Alert variant="destructive" role="alert"><AlertDescription>{general}</AlertDescription></Alert>}
          <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
            <FieldRow id="seller-kind" label="Tipo" error={errors.kind}>
              {(p) => (
                <select {...p} className="cf-select-line" value={form.kind} onChange={(e) => set('kind', e.target.value as SellerKind)}>
                  <option value="oficina">De la oficina</option>
                  <option value="externo">Externo</option>
                </select>
              )}
            </FieldRow>
            <FieldRow id="seller-phone" label="Teléfono" error={errors.phone}>
              {(p) => <input {...p} type="tel" maxLength={30} className="cf-input cf-input--mono" value={form.phone} onChange={(e) => set('phone', e.target.value)} />}
            </FieldRow>
            <FieldRow id="seller-email" label="Correo" error={errors.email} hint="Para contactarlo y para el comprobante. No cambia el correo con que entra al sistema.">
              {(p) => <input {...p} type="email" maxLength={254} autoComplete="off" className="cf-input" value={form.email} onChange={(e) => set('email', e.target.value)} />}
            </FieldRow>
            <div className="hidden sm:block" aria-hidden="true" />
            <FieldRow id="seller-id-type" label="Documento" error={errors.id_type}>
              {(p) => (
                <select {...p} className="cf-select-line" value={form.id_type} onChange={(e) => set('id_type', e.target.value as SellerBody['id_type'])}>
                  <option value="">Sin documento</option>
                  <option value="cedula">Cédula</option>
                  <option value="rnc">RNC</option>
                  <option value="passport">Pasaporte</option>
                </select>
              )}
            </FieldRow>
            <FieldRow id="seller-id-number" label="Número de documento" error={errors.id_number} hint={form.id_type === 'cedula' ? '11 dígitos' : form.id_type === 'rnc' ? '9 dígitos' : undefined}>
              {(p) => <input {...p} maxLength={30} className="cf-input cf-input--mono" value={form.id_number} onChange={(e) => set('id_number', e.target.value)} />}
            </FieldRow>
          </div>
          <FieldRow id="seller-address" label="Dirección" error={errors.address}>
            {(p) => <input {...p} maxLength={255} className="cf-input" value={form.address} onChange={(e) => set('address', e.target.value)} />}
          </FieldRow>
          <fieldset>
            <legend className="cf-label">Cuenta donde cobra la comisión</legend>
            <div className="mt-2 grid gap-x-6 gap-y-5 sm:grid-cols-3">
              <FieldRow id="seller-bank" label="Banco" error={errors.bank_name}>
                {(p) => <input {...p} maxLength={100} className="cf-input" value={form.bank_name} onChange={(e) => set('bank_name', e.target.value)} />}
              </FieldRow>
              <FieldRow id="seller-account-type" label="Tipo de cuenta" error={errors.bank_account_type}>
                {(p) => (
                  <select {...p} className="cf-select-line" value={form.bank_account_type} onChange={(e) => set('bank_account_type', e.target.value as SellerBody['bank_account_type'])}>
                    <option value="">—</option>
                    <option value="ahorros">Ahorros</option>
                    <option value="corriente">Corriente</option>
                  </select>
                )}
              </FieldRow>
              <FieldRow id="seller-account" label="Número de cuenta" error={errors.bank_account_number}>
                {(p) => <input {...p} maxLength={40} className="cf-input cf-input--mono" value={form.bank_account_number} onChange={(e) => set('bank_account_number', e.target.value)} />}
              </FieldRow>
            </div>
          </fieldset>
          <FieldRow id="seller-notes" label="Notas" error={errors.notes} hint="Opcional, hasta 255 caracteres.">
            {(p) => <input {...p} maxLength={255} className="cf-input" value={form.notes} onChange={(e) => set('notes', e.target.value)} />}
          </FieldRow>
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={save.isPending}>Cancelar</button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={save.isPending}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Guardar
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
