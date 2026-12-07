import { useState, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, ImageOff } from 'lucide-react';

/**
 * Galería del proyecto en la página pública. Sin avance automático: sólo botones o flechas del
 * teclado. Las URL son las que da la API (firmadas, caducan); una foto que no carga muestra un
 * marcador en su lugar.
 */
export function PhotoCarousel({ photos, projectName }: { photos: string[]; projectName: string }) {
  const [index, setIndex] = useState(0);
  const [broken, setBroken] = useState<Set<number>>(new Set());
  const total = photos.length;
  if (total === 0) return null;

  const go = (delta: 1 | -1) => setIndex((i) => (i + delta + total) % total);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (total < 2) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
  };
  const alt = `Foto ${index + 1} de ${total} del proyecto ${projectName}`;

  return (
    <section
      aria-label={`Fotos del proyecto ${projectName}`}
      aria-roledescription="carrusel"
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="relative overflow-hidden rounded border border-forest-900/10 bg-sage-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-900"
    >
      <div className="aspect-[16/9] w-full">
        {broken.has(index) ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-sage-600">
            <ImageOff className="h-8 w-8" aria-hidden="true" />
            <span className="text-[13px]">Foto no disponible</span>
          </div>
        ) : (
          <img
            key={photos[index]}
            src={photos[index]}
            alt={alt}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setBroken((prev) => new Set(prev).add(index))}
            className="h-full w-full object-cover"
          />
        )}
      </div>
      {total > 1 && (
        <>
          <button type="button" aria-label="Foto anterior" onClick={() => go(-1)} className="cf-btn cf-btn--secondary cf-btn--icon absolute left-2 top-[calc(50%-18px)]">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button type="button" aria-label="Foto siguiente" onClick={() => go(1)} className="cf-btn cf-btn--secondary cf-btn--icon absolute right-2 top-[calc(50%-18px)]">
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
          <span className="cf-mono absolute bottom-2 right-2 rounded bg-forest-900/80 px-2 py-0.5 text-[11px] text-white" aria-hidden="true">
            {index + 1} / {total}
          </span>
        </>
      )}
    </section>
  );
}
