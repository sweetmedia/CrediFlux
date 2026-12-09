/**
 * Las novedades de CrediFlux, tal como se le cuentan a quien lo usa.
 *
 * Es la fuente de la pantalla `/novedades` (se llega desde el menú de usuario)
 * y va en TypeScript y no en Markdown porque el build del frontend sólo ve
 * `frontend/`: el `CHANGELOG.md` de la raíz no llega al bundle. El CHANGELOG
 * existe igual, para el repo, y la prueba `lib/novedades.test.ts` comprueba
 * que los dos hablen de las mismas entradas y versiones.
 *
 * No se edita a mano: lo escribe `scripts/release/release.mjs` al desplegar,
 * desde las entradas de `changelog.d/` (ver su README). La v1.0.0 se escribió
 * a mano una vez, como resumen de lo que había en producción.
 *
 * Cada entrada se escribe para el personal de la financiera, no para quien
 * programa: qué puede hacer ahora o qué dejó de fallar. Lo interno (pruebas,
 * refactors, planes) no va aquí; va plegado en el `CHANGELOG.md`.
 */

export type Tipo = 'nuevo' | 'mejora' | 'corregido';

export interface Novedad {
  /**
   * El id de su entrada de `changelog.d/` (el slug de la rama). En el
   * CHANGELOG va al final de cada viñeta como `<!-- id -->`.
   */
  id: string;
  /** ISO, el día del despliegue en hora de RD. */
  fecha: string;
  /** SemVer sin «v». Coincide con un `## vX.Y.Z` del CHANGELOG y con un tag. */
  version: string;
  /** Módulo como lo ve el usuario: «Préstamos», «Configuración». */
  area: string;
  tipo: Tipo;
  texto: string;
}

export const TIPO_LABEL: Record<Tipo, string> = {
  nuevo: 'Nuevo',
  mejora: 'Mejora',
  corregido: 'Corregido',
};

/** Más reciente primero. Dentro de una versión, el orden es el de lectura. */
export const NOVEDADES: Novedad[] = [
  // ── 2026-10-29 · v1.0.0 ─────────────────────────────────────────────────
  {
    id: 'v1-acceso',
    fecha: '2026-10-29',
    version: '1.0.0',
    area: 'Acceso',
    tipo: 'nuevo',
    texto:
      'Cada financiera tiene su propia dirección en CrediFlux y se registra en cuatro pasos. Para entrar se escribe la dirección de la financiera, el correo y la contraseña; el dueño y los administradores confirman además con un código de verificación en dos pasos. Si se olvida la contraseña, se pide un enlace para crear una nueva, y al escribirla se ve en vivo qué requisitos cumple.',
  },
  {
    id: 'v1-clientes',
    fecha: '2026-10-29',
    version: '1.0.0',
    area: 'Clientes',
    tipo: 'nuevo',
    texto:
      'Registre a sus clientes con sus datos personales, de contacto y de trabajo. Al escribir la cédula, CrediFlux la busca en el padrón de la JCE y rellena el nombre, los apellidos y la fecha de nacimiento; un RNC se busca en la DGII.',
  },
  {
    id: 'v1-prestamos',
    fecha: '2026-10-29',
    version: '1.0.0',
    area: 'Préstamos',
    tipo: 'nuevo',
    texto:
      'Cree solicitudes de préstamo, apruébelas y desembólselas, con su tabla de cuotas. Los topes de la política de la financiera (tasa, monto y plazo) se respetan al crear el préstamo. El contrato sale de la plantilla de CrediFlux con los montos en letras, y el cliente lo puede firmar desde un enlace. La calculadora simula un préstamo antes de crearlo.',
  },
  {
    id: 'v1-pagos-caja',
    fecha: '2026-10-29',
    version: '1.0.0',
    area: 'Pagos y caja',
    tipo: 'nuevo',
    texto:
      'Registre los pagos de cada préstamo con su recibo y lleve la caja del día con su apertura y su cierre. Un pago registrado no se edita: si hubo un error, se revierte con un motivo y con el código de verificación del dueño o de un administrador, y queda en la bitácora.',
  },
  {
    id: 'v1-cobros',
    fecha: '2026-10-29',
    version: '1.0.0',
    area: 'Cobros',
    tipo: 'nuevo',
    texto:
      'La mora de las cuotas vencidas se calcula sola cada día. Programe recordatorios de pago y avisos de mora por WhatsApp con las plantillas aprobadas por Meta, y dé a sus cobradores su propia vista con los cobros del día.',
  },
  {
    id: 'v1-facturacion',
    fecha: '2026-10-29',
    version: '1.0.0',
    area: 'Facturación electrónica',
    tipo: 'nuevo',
    texto:
      'Emita comprobantes fiscales electrónicos (e-CF) a través de NexConnect desde la factura, vea su estado ante la DGII y anúlelos con una nota de crédito (E34).',
  },
  {
    id: 'v1-equipo',
    fecha: '2026-10-29',
    version: '1.0.0',
    area: 'Equipo y roles',
    tipo: 'nuevo',
    texto:
      'Cada financiera tiene sus roles, y cada rol, sus permisos: quién registra clientes, quién aprueba préstamos, quién cobra. Si alguien intenta abrir algo para lo que no tiene permiso, la pantalla le dice qué permiso le falta.',
  },
  {
    id: 'v1-apariencia',
    fecha: '2026-10-29',
    version: '1.0.0',
    area: 'Apariencia',
    tipo: 'nuevo',
    texto:
      'CrediFlux estrena diseño y se puede usar en tema claro, oscuro o el del sistema. En el teléfono, la barra de abajo lleva a lo de todos los días, con un botón para cobrar.',
  },
];

/** La versión más reciente publicada. */
export const VERSION_ACTUAL: string = NOVEDADES[0]?.version ?? '1.0.0';

export interface GrupoVersion {
  version: string;
  /** El día del despliegue (el de la primera entrada de la versión). */
  fecha: string;
  entradas: Novedad[];
}

/** Agrupa por versión conservando el orden (más reciente primero). */
export function porVersion(lista: Novedad[]): GrupoVersion[] {
  const grupos = new Map<string, GrupoVersion>();
  for (const n of lista) {
    const g = grupos.get(n.version);
    if (g) g.entradas.push(n);
    else grupos.set(n.version, { version: n.version, fecha: n.fecha, entradas: [n] });
  }
  return Array.from(grupos.values());
}

const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

/** «29 de octubre de 2026», sin depender del `Intl` del navegador. */
export function fechaLarga(iso: string): string {
  const [a, m, d] = iso.split('-').map(Number);
  return `${d} de ${MESES[m - 1]} de ${a}`;
}
