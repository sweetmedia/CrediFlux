/** Campos de mora de una cuota (el serializador los manda como texto decimal). */
export interface MoraCuota {
  late_fee_amount?: unknown;
  late_fee_paid?: unknown;
  late_fee_waived?: unknown;
}

const centavos = (valor: unknown) => Math.round((Number(valor) || 0) * 100);

/**
 * Mora pendiente de una cuota = late_fee_amount − late_fee_paid − late_fee_waived, calculada en
 * centavos y nunca negativa. Es la misma cuenta del backend; no la repitas en cada pantalla.
 */
export function moraPendiente(cuota: MoraCuota): number {
  const pendiente = centavos(cuota.late_fee_amount) - centavos(cuota.late_fee_paid) - centavos(cuota.late_fee_waived);
  return Math.max(0, pendiente) / 100;
}
