/** «a», «a y b», «a, b y c». */
export function unirY(partes: string[]): string {
  if (partes.length <= 1) return partes.join('');
  return `${partes.slice(0, -1).join(', ')} y ${partes[partes.length - 1]}`;
}

/** «{n} cambio(s) sin guardar · {etiquetas}», sin repetir etiquetas. */
export function textoBarra(etiquetas: string[]): string {
  const unicas = [...new Set(etiquetas)];
  const n = unicas.length;
  return `${n} ${n === 1 ? 'cambio sin guardar' : 'cambios sin guardar'} · ${unirY(unicas)}`;
}
