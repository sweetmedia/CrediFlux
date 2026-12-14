import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Loader2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import Image from '@/components/ui/image';
import { CONSTRUCTORA_KEY, useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import { MAX_PHOTOS, movedIds, validatePhoto } from '@/lib/constructora/photos';
import type { Project, ProjectPhoto } from '@/types/constructora';

/**
 * Galería del proyecto. La primera foto es la portada de la galería. Con `canManage` se puede subir
 * (hasta 12), cambiar el pie, mover con «Subir»/«Bajar» (funcionan con teclado) y quitar. Las URLs
 * vienen firmadas (se cargan con `<img>` sin JWT) y caducan: al volver a pedir el proyecto se renuevan.
 */
/** Botón de icono sobre la foto (mover o quitar): aparece al pasar el cursor o al enfocar con el teclado. */
const TOOL = 'flex h-7 w-7 items-center justify-center rounded bg-white/95 text-forest-900 shadow-sm hover:bg-white disabled:opacity-40 [&_svg]:h-3.5 [&_svg]:w-3.5';

export function ProjectGallery({ project, canManage }: { project: Project; canManage: boolean }) {
  const photos = [...project.photos].sort((a, b) => a.order - b.order);
  const [removing, setRemoving] = useState<ProjectPhoto | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const busy = useRef(false);

  const upload = useConstructoraMutation((file: File) => constructoraAPI.uploadProjectPhoto(project.id, file));
  const reorder = useConstructoraMutation((ids: string[]) => constructoraAPI.reorderProjectPhotos(project.id, ids));
  const remove = useConstructoraMutation((photoId: string) => constructoraAPI.deleteProjectPhoto(project.id, photoId));
  const pending = upload.isPending || reorder.isPending || remove.isPending;

  async function run<T>(action: () => Promise<T>, ok: string, fallback: string): Promise<boolean> {
    if (busy.current) return false;
    busy.current = true;
    try {
      await action();
      toast.success(ok);
      return true;
    } catch (err) {
      toast.error(constructoraError(err, fallback));
      return false;
    } finally {
      busy.current = false;
    }
  }

  async function onPick(files: FileList | null) {
    const file = files?.[0];
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    const invalid = validatePhoto(file);
    if (invalid) {
      toast.error(invalid);
      return;
    }
    await run(() => upload.mutateAsync(file), 'Foto agregada', 'No se pudo subir la foto.');
  }

  function move(index: number, delta: -1 | 1) {
    const ids = movedIds(photos.map((p) => p.id), index, delta);
    if (ids) void run(() => reorder.mutateAsync(ids), 'Orden actualizado', 'No se pudo cambiar el orden.');
  }

  if (photos.length === 0 && !canManage) return null;

  return (
    <section className="mb-8" aria-labelledby="gal-t">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <h2 id="gal-t" className="cf-sec__title" style={{ fontSize: 18 }}>
          Fotos del proyecto <span className="cf-mono text-[13px] font-normal text-sage-600">{photos.length}/{MAX_PHOTOS}</span>
        </h2>
        {canManage && (
          <>
            <input
              ref={fileRef}
              id="gal-file"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              aria-label="Elegir foto para la galería"
              onChange={(e) => void onPick(e.target.files)}
            />
            <button
              type="button"
              className="cf-btn cf-btn--secondary"
              disabled={pending || photos.length >= MAX_PHOTOS}
              onClick={() => fileRef.current?.click()}
            >
              {upload.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {upload.isPending ? 'Subiendo…' : 'Subir foto'}
            </button>
          </>
        )}
      </div>

      {photos.length === 0 ? (
        <p className="rounded border border-dashed border-forest-900/25 px-5 py-6 text-[13px] text-sage-600">
          Todavía no hay fotos. La primera que subas será la portada de la galería. JPG, PNG o WebP de hasta 5 MB.
        </p>
      ) : (
        <ul className="flex flex-wrap gap-4" aria-label="Galería">
          {photos.map((photo, index) => {
            const label = photo.caption || `foto ${index + 1}`;
            return (
              <li key={photo.id} className="group w-[200px]">
                <div className="relative">
                  <GalleryImage
                    src={photo.url}
                    alt={photo.caption ? `${photo.caption} — ${project.name}` : `Foto ${index + 1} de ${project.name}`}
                    className="h-[150px] w-[200px] rounded border border-forest-900/10 object-cover"
                  />
                  {index === 0 && (
                    <span className="absolute left-2 top-2 rounded bg-white/90 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-widest text-forest-900">
                      Portada
                    </span>
                  )}
                  {canManage && (
                    <div className="absolute right-1.5 top-1.5 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                      <button type="button" className={TOOL} disabled={pending || index === 0} title="Mover antes"
                        aria-label={`Subir ${label} una posición`} onClick={() => move(index, -1)}><ChevronLeft aria-hidden="true" /></button>
                      <button type="button" className={TOOL} disabled={pending || index === photos.length - 1} title="Mover después"
                        aria-label={`Bajar ${label} una posición`} onClick={() => move(index, 1)}><ChevronRight aria-hidden="true" /></button>
                      <button type="button" className={`${TOOL} hover:text-flame-700`} disabled={pending} title="Quitar"
                        aria-label={`Quitar ${label}`} onClick={() => setRemoving(photo)}><Trash2 aria-hidden="true" /></button>
                    </div>
                  )}
                </div>
                {canManage ? (
                  <CaptionField photo={photo} projectId={project.id} disabled={pending} />
                ) : (
                  photo.caption && <p className="mt-1 text-[12px] text-sage-600">{photo.caption}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-2 text-[12px] text-sage-600">
        La primera foto es la portada de la galería. {canManage ? 'Pasa el cursor sobre una foto para moverla o quitarla. ' : ''}Los planos van por tipo de unidad.
      </p>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title="¿Quitar la foto?"
        description="La foto sale de la galería y su archivo se borra. La portada del proyecto no cambia."
        confirmLabel="Quitar foto"
        variant="destructive"
        onConfirm={async () => {
          if (!removing) return;
          return run(() => remove.mutateAsync(removing.id), 'Foto quitada', 'No se pudo quitar la foto.');
        }}
      />
    </section>
  );
}

/** Pie de foto: se guarda al salir del campo (o con Enter) si cambió. */
function CaptionField({ photo, projectId, disabled }: { photo: ProjectPhoto; projectId: string; disabled: boolean }) {
  const [value, setValue] = useState(photo.caption);
  const save = useConstructoraMutation((caption: string) => constructoraAPI.updateProjectPhoto(projectId, photo.id, caption));
  const saving = useRef(false);
  /** Último pie guardado (o recibido): Enter y luego blur no mandan el mismo PATCH dos veces. */
  const saved = useRef(photo.caption);

  async function commit() {
    const caption = value.trim();
    if (caption === saved.current || saving.current) return;
    saving.current = true;
    try {
      await save.mutateAsync(caption);
      saved.current = caption;
      toast.success('Pie de foto guardado');
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo guardar el pie de foto.'));
      setValue(saved.current);
    } finally {
      saving.current = false;
    }
  }

  return (
    <input
      className="cf-input mt-2 w-full"
      maxLength={120}
      placeholder="Pie de foto"
      aria-label={`Pie de foto de ${photo.caption || 'la foto'}`}
      value={value}
      disabled={disabled}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void commit(); } }}
    />
  );
}

/** La URL firmada caduca: si la imagen no carga se muestra un recuadro neutro y se vuelve a pedir el proyecto una vez. */
function GalleryImage({ src, alt, className }: { src: string; alt: string; className: string }) {
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState<string | null>(null);
  const refetched = useRef(false);
  if (failed === src) {
    return (
      <div role="img" aria-label={alt} className={`${className} flex items-center justify-center bg-forest-50 p-2 text-center text-[12px] text-sage-600`}>
        {alt}
      </div>
    );
  }
  return (
    <Image
      src={src}
      alt={alt}
      className={className}
      onError={() => {
        setFailed(src);
        if (!refetched.current) {
          refetched.current = true;
          void queryClient.invalidateQueries({ queryKey: CONSTRUCTORA_KEY });
        }
      }}
    />
  );
}
