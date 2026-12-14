import { useMemo, useState, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, ImageOff } from 'lucide-react';

/** Botón de anterior/siguiente: círculo blanco con sombra para que se vea sobre cualquier foto. */
const NAV = 'absolute top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 text-forest-900 shadow-md ring-1 ring-forest-900/10 transition hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-900';

/**
 * Galería del proyecto en la página pública. Sin avance automático: sólo botones o flechas del
 * teclado. Las URL son las que da la API (firmadas, caducan); una foto que no carga muestra un
 * marcador en su lugar.
 */
export function PhotoCarousel({ photos: raw, projectName }: { photos: (string | null)[]; projectName: string }) {
  const photos = useMemo(() => raw.filter((url): url is string => typeof url === 'string' && url !== ''), [raw]);
  const [position, setIndex] = useState(0);
  // Las rotas se recuerdan por URL: reordenar o recargar la lista no mueve el marcador a otra foto.
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const total = photos.length;
  if (total === 0) return null;
  const index = Math.min(position, total - 1);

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
        {broken.has(photos[index]) ? (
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
            onError={() => setBroken((prev) => new Set(prev).add(photos[index]))}
            className="h-full w-full object-cover"
          />
        )}
      </div>
      {total > 1 && (
        <>
          <button type="button" aria-label="Foto anterior" onClick={() => go(-1)} className={`${NAV} left-3`}>
            <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          </button>
          <button type="button" aria-label="Foto siguiente" onClick={() => go(1)} className={`${NAV} right-3`}>
            <ChevronRight className="h-5 w-5" aria-hidden="true" />
          </button>
          <span className="cf-mono absolute bottom-2 right-2 rounded bg-forest-900/80 px-2 py-0.5 text-[11px] text-white" aria-hidden="true">
            {index + 1} / {total}
          </span>
        </>
      )}
    </section>
  );
}
