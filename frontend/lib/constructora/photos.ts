/** Galería del proyecto: mismas reglas que el servidor (`validate_upload`, `foto`; `MAX_PROJECT_PHOTOS`). */
export const MAX_PHOTOS = 12;
const PHOTO_EXT = ['png', 'jpg', 'jpeg', 'webp'];
const PHOTO_MAX = 5 * 1024 * 1024;

/** `null` si la foto sirve; si no, el motivo en español. */
export function validatePhoto(file: File): string | null {
  const dot = file.name.lastIndexOf('.');
  const ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  if (!PHOTO_EXT.includes(ext)) {
    return `La foto debe ser un archivo ${PHOTO_EXT.join(', ')} (no ${ext ? `.${ext}` : 'sin extensión'}).`;
  }
  if (file.size > PHOTO_MAX) return 'La foto no puede pasar de 5 MB.';
  return null;
}

/** Ids en el orden nuevo al mover la foto `index` `delta` posiciones; `null` si no se puede mover. */
export function movedIds(ids: string[], index: number, delta: -1 | 1): string[] | null {
  const to = index + delta;
  if (index < 0 || index >= ids.length || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}
