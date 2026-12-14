// Tipos de `changelog.mjs` para quien lo importa desde TypeScript (las pruebas del frontend).
export const TIPOS: readonly string[];
export const ID: RegExp;
export const MARCA: RegExp;
export function marca(id: string): string;

export interface Fragmento {
  id: string;
  tipo: "nuevo" | "mejora" | "corregido" | "interno";
  area: string;
  mayor: boolean;
  changelog: string;
  novedad: string;
  interno: string;
}

export function leerFragmento(texto: string, nombre: string): { fragmento: Fragmento | null; errores: string[] };
export function siguienteVersion(actual: string, fragmentos: Fragmento[]): string;
export function versionActual(changelog: string): string;
export function fechaRD(ahora?: Date): { iso: string; larga: string };
export function publicar(o: { changelog: string; novedades: string; fragmentos: Fragmento[]; ahora?: Date }): {
  /** null = sólo había entradas internas: no se publica nada todavía. */
  version: string | null;
  changelog: string;
  novedades: string;
};
