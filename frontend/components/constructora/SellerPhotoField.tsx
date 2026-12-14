import { useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { SellerAvatar } from '@/components/constructora/SellerAvatar';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import { validatePhoto } from '@/lib/constructora/photos';
import type { Seller } from '@/types/constructora';

/** Foto de perfil del vendedor: se guarda al elegirla (no espera al «Guardar» de la ficha). */
export function SellerPhotoField({ seller }: { seller: Seller }) {
  const [photo, setPhoto] = useState(seller.photo);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const upload = useConstructoraMutation((file: File) => constructoraAPI.uploadSellerPhoto(seller.id, file));
  const remove = useConstructoraMutation(() => constructoraAPI.deleteSellerPhoto(seller.id));
  const busy = upload.isPending || remove.isPending;

  function pick(file: File | undefined) {
    if (input.current) input.current.value = '';
    if (!file) return;
    const invalid = validatePhoto(file);
    setError(invalid);
    if (invalid) return;
    upload.mutate(file, {
      onSuccess: (saved) => { setPhoto(saved.photo); toast.success('Foto guardada'); },
      onError: (err) => setError(constructoraError(err, 'No se pudo subir la foto.')),
    });
  }

  function clear() {
    setError(null);
    remove.mutate(undefined, {
      onSuccess: (saved) => { setPhoto(saved.photo); toast.success('Foto quitada'); },
      onError: (err) => setError(constructoraError(err, 'No se pudo quitar la foto.')),
    });
  }

  return (
    <div>
      <div className="flex items-center gap-4">
        <SellerAvatar name={seller.name} photo={photo} size={72} />
        <div>
          <span className="cf-label block">Foto de perfil</span>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={busy} onClick={() => input.current?.click()}>
              {upload.isPending && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {photo ? 'Cambiar foto' : 'Subir foto'}
            </button>
            {photo && <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={busy} onClick={clear}>Quitar foto</button>}
          </div>
          <p className="mt-1.5 text-[12px] text-sage-600">PNG, JPG o WEBP, hasta 5 MB.</p>
        </div>
      </div>
      <input
        ref={input} type="file" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" className="sr-only"
        aria-label="Foto de perfil del vendedor" tabIndex={-1} onChange={(e) => pick(e.target.files?.[0])}
      />
      {error && <p className="cf-error mt-2" role="alert">{error}</p>}
    </div>
  );
}
