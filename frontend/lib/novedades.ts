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
  // ── 2026-12-14 · v1.3.2 ───────────────────────────────────────────────────
  {
    id: 'link-disponibilidad-sin-clave',
    fecha: '2026-12-14',
    version: '1.3.2',
    area: 'Constructora',
    tipo: 'corregido',
    texto:
      'Si la constructora todavía no tenía su clave pública, el botón «Copiar link de disponibilidad» copiaba un enlace que no abría. Ahora avisa que falta la clave y lleva a Configuración, donde se crea con un clic.',
  },
  // ── 2026-12-14 · v1.3.1 ───────────────────────────────────────────────────
  {
    id: 'recarga-version-nueva',
    fecha: '2026-12-14',
    version: '1.3.1',
    area: 'General',
    tipo: 'corregido',
    texto:
      'Cuando publicamos una versión nueva y tenías CrediFlux abierto, al cambiar de pantalla podía salir un error en inglés. Ahora la página se recarga sola con la versión nueva, sin cerrar tu sesión.',
  },
  // ── 2026-12-14 · v1.3.0 ───────────────────────────────────────────────────
  {
    id: 'constructora',
    fecha: '2026-12-14',
    version: '1.3.0',
    area: 'Constructora',
    tipo: 'nuevo',
    texto:
      'CrediFlux ahora también sirve para constructoras: un módulo opcional, que se enciende por empresa, lleva los proyectos y sus unidades, las ventas con su plan de pagos del inicial, los pagos en pesos o dólares con la tasa del día, los prospectos, las comisiones de los vendedores y los impresos del comprador. Trae además una página pública de disponibilidad para compartir con los clientes.',
  },
  {
    id: 'impresos-tamanos',
    fecha: '2026-12-14',
    version: '1.3.0',
    area: 'Impresos',
    tipo: 'mejora',
    texto:
      'Todo lo que se imprime en caja ahora deja elegir el tamaño: carta para archivar o ticket de 80 mm para la impresora térmica. El recibo de oficina pasa a carta, y el desembolso, el compromiso de pago y la tabla de amortización ganan el tamaño que les faltaba.',
  },
  // ── 2026-12-10 · v1.2.0 ───────────────────────────────────────────────────
  {
    id: 'impresos',
    fecha: '2026-12-10',
    version: '1.2.0',
    area: 'Impresos',
    tipo: 'mejora',
    texto:
      'Los recibos, contratos, estados de cuenta y el cierre de caja salen con el diseño nuevo. Las reimpresiones de un recibo llevan la marca «COPIA».',
  },
  {
    id: 'moneda-por-objeto',
    fecha: '2026-12-10',
    version: '1.2.0',
    area: 'Préstamos',
    tipo: 'mejora',
    texto:
      'Los pagos, las cuotas, las garantías, las condonaciones, las gestiones de cobro y los movimientos de caja ahora guardan y muestran su propia moneda, sin importar cuál sea la moneda por defecto de la financiera.',
  },
  {
    id: 'moneda-totales',
    fecha: '2026-12-10',
    version: '1.2.0',
    area: 'Tableros y reportes',
    tipo: 'corregido',
    texto:
      'Los totales de los tableros, las listas, la mora, la cobranza y la caja ahora se calculan por moneda: nunca se suman dólares con pesos. Con una sola moneda todo se ve igual que antes.',
  },
  // ── 2026-12-09 · v1.1.0 ───────────────────────────────────────────────────
  {
    id: 'f3a-clientes-prestamos',
    fecha: '2026-12-09',
    version: '1.1.0',
    area: 'Clientes y préstamos',
    tipo: 'nuevo',
    texto:
      'Registrar clientes y préstamos es ahora más rápido y no se traba. El alta del cliente va en cinco pasos, busca la cédula en el padrón de la JCE y pide los datos que de verdad usan las financieras (estado civil, sector, referencias, ingreso, tipo de vivienda). La solicitud del préstamo va en seis pasos y enseña el contrato antes de crearla. Las listas de clientes y préstamos dicen de un vistazo el balance, el último pago y la mora, y la pestaña «Por desembolsar» reúne lo aprobado que falta entregar. Ya no falla crear un cliente o un préstamo con un campo opcional vacío, y los totales del préstamo cuadran con la calculadora.',
  },
  {
    id: 'f3b-pagos',
    fecha: '2026-12-09',
    version: '1.1.0',
    area: 'Pagos',
    tipo: 'nuevo',
    texto:
      'Registrar un pago ahora enseña antes de guardar cómo se reparte: cuánto va a mora, a interés y a capital de cada cuota, según el orden que fije su financiera en Configuración. El recibo lleva ese reparto y se puede mandar por WhatsApp. La lista de pagos tiene filtros por mes, cobrador y cédula, se ordena por cualquier columna y se exporta. Si hace falta perdonar la mora de un cliente, el dueño o un administrador la condona, toda o una parte, con su código y un motivo, y queda en la bitácora.',
  },
  {
    id: 'f3b2-calculadora-dashboard',
    fecha: '2026-12-09',
    version: '1.1.0',
    area: 'Dashboard y calculadora',
    tipo: 'nuevo',
    texto:
      'El inicio de CrediFlux cambia según quién entra. Gerencia ve la salud de la cartera (cuánto está al día y cuánto en mora por tramos, la eficiencia de cobro y lo cobrado contra lo programado) y lo que pide atención hoy. Cobranza ve su cola de gestiones ordenada por prioridad, las promesas de pago y la mora por tramo. La calculadora compara los métodos de cálculo en vivo, enseña la tabla de amortización y con un toque saca el PDF, lo manda por WhatsApp o crea el préstamo. Y si un cliente salda antes de tiempo, se cobran completas las cuotas mínimas que dice su contrato.',
  },
  {
    id: 'f3c-movil',
    fecha: '2026-12-09',
    version: '1.1.0',
    area: 'Móvil',
    tipo: 'nuevo',
    texto:
      'CrediFlux se usa cómodo en el teléfono. El inicio dice lo que hay que cobrar hoy y lo que pide atención; clientes y préstamos van en filas grandes; la ficha del cliente lo llama o le escribe por WhatsApp con un toque, y el préstamo enseña su balance y sus cuotas. Cobrar es rápido: el monto con atajos, el método con un toque y el botón siempre a mano. También en tema oscuro.',
  },
  {
    id: 'f4a-equipo-mora',
    fecha: '2026-12-09',
    version: '1.1.0',
    area: 'Equipo, roles y mora',
    tipo: 'nuevo',
    texto:
      'Ahora cada préstamo en mora puede tener su cobrador. La pantalla de mora reúne toda la cartera vencida por tramos, con lo vencido, la mora, la última gestión y la promesa de cada préstamo, y el supervisor reparte los préstamos entre los cobradores en lote. En Equipo se busca y filtra a los usuarios, se ve quién tiene la verificación en dos pasos, se dan de alta con su rol y, si alguien olvida su contraseña, el administrador le pone una temporal. En Roles se crea o duplica un rol, se ajustan sus permisos por módulo y se devuelve un rol del sistema a como venía.',
  },
  {
    id: 'f4b-configuracion',
    fecha: '2026-12-09',
    version: '1.1.0',
    area: 'Configuración',
    tipo: 'nuevo',
    texto:
      'Configuración se rehízo. El índice dice de un vistazo cómo está cada parte y avisa lo que requiere atención, como un administrador sin verificación en dos pasos o comprobantes por agotarse. En Políticas de préstamos cada cambio enseña cómo estaba antes, se guarda de una vez y, al lado, se ve el préstamo típico y cuántos préstamos vivos quedarían fuera de los topes nuevos. La financiera puede prestar en varias monedas, cada una con sus propios montos, y fijar los días de gracia antes del primer pago. Facturación electrónica, Organización, Apariencia y Canales tienen su propia página, y Mi perfil y Seguridad se abren desde su menú de usuario.',
  },
  {
    id: 'arreglos-sesion-movil',
    fecha: '2026-12-09',
    version: '1.1.0',
    area: 'Sesión',
    tipo: 'corregido',
    texto:
      'Si al abrir CrediFlux el servidor tardaba o la conexión fallaba un momento, la app cerraba la sesión y había que entrar otra vez. Ya no: sólo pide entrar de nuevo cuando la sesión de verdad venció. En el teléfono, la última fila de las listas ya no queda debajo del botón del asistente.',
  },
  {
    id: 'moneda-prestamo-nuevo',
    fecha: '2026-12-09',
    version: '1.1.0',
    area: 'Préstamos',
    tipo: 'corregido',
    texto:
      'Si tu financiera trabaja con una moneda por defecto distinta del peso dominicano, el asistente de nuevo préstamo ya no muestra RD$ fijo: el monto, la cuota, el cronograma, los totales y las garantías salen con el símbolo de esa moneda. El ingreso mensual del cliente o del garante se muestra con la moneda en que está guardado, y al condonar mora los montos usan la moneda del préstamo.',
  },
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
