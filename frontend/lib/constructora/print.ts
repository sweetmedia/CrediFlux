/** Tamaño de un impreso: carta (por defecto) o ticket de 80 mm para impresora térmica. */
export type FormatoImpreso = 'carta' | 'ticket';

/** Las dos opciones del menú de tamaños de cualquier botón de imprimir. */
export const TAMANOS_IMPRESO: { label: string; formato: FormatoImpreso }[] = [
  { label: 'Carta', formato: 'carta' },
  { label: 'Ticket 80 mm', formato: 'ticket' },
];
