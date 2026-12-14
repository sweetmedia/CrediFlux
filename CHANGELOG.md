# Novedades

Lo que cambió para quien usa CrediFlux, de lo más reciente a lo más antiguo. Se escribe para el personal de la financiera, no para el programador: qué puede hacer ahora o qué dejó de fallar.

Lo mismo se ve dentro del producto, en **`/novedades`** (menú de usuario › Novedades). Las dos vistas salen de la misma lista: este fichero y `frontend/lib/novedades.ts` hablan de las mismas entradas, unidas por el comentario `<!-- id -->` que cierra cada viñeta, y la prueba `frontend/lib/novedades.test.ts` lo comprueba.

Lo que el usuario no nota (pruebas, refactors, planes y diseños) va plegado al final de cada versión, en «Interno».

**Versiones.** Cada despliegue a producción lleva una versión [SemVer](https://semver.org/lang/es/), desde la **v1.0.0** (lo que estaba en producción el 29 de octubre de 2026): MINOR si trae algo nuevo o una mejora, PATCH si sólo corrige, MAJOR si rompe algo que la financiera usaba. Cada versión tiene su tag `vX.Y.Z`. Las entradas no se escriben aquí: cada rama deja la suya en [`changelog.d/`](changelog.d/README.md) y se publican al desplegar.

---

## v1.3.2 — 14 de diciembre de 2026

### Corregido

- **Constructora** — «Copiar link de disponibilidad» ya no copia un enlace que abre «el enlace no es válido» cuando la empresa aún no tiene clave pública: avisa y lleva a crearla. En Configuración el botón dice «Crear clave» mientras no haya una. <!-- link-disponibilidad-sin-clave -->

<details>
<summary>Interno</summary>

- `app/constructora/projects/[id]/page.tsx`: sin `public_key` no se copia nada (aviso con acción a `/settings/constructora#cs-api`). `PublicApiSection`: «Crear clave» y diálogo propio cuando no hay clave anterior.

</details>

## v1.3.1 — 14 de diciembre de 2026

### Corregido

- **General** — Si se publica una versión nueva mientras tienes CrediFlux abierto, la página se recarga sola al cambiar de pantalla; ya no sale el error en inglés «Unexpected Application Error». <!-- recarga-version-nueva -->

<details>
<summary>Interno</summary>

- `app/route-error.tsx` como `errorElement` de la ruta raíz: un chunk perdido («Failed to fetch dynamically imported module») recarga una vez (marca en `sessionStorage`, 15 s, para no entrar en bucle); cualquier otro error muestra una pantalla propia con «Recargar».

</details>

## v1.3.0 — 14 de diciembre de 2026

### Nuevo

- **Constructora** — Módulo nuevo y opcional para constructoras e inmobiliarias: se enciende por empresa y, apagado, no aparece en el menú ni cambia nada de préstamos. <!-- constructora -->
- **Proyectos** — Proyectos con torres, tipos de unidad, fotos, plano y precio por piso; mapa de unidades con su estado (disponible, bloqueada, vendida) e inventario. <!-- constructora -->
- **Ventas** — Venta de una unidad con plan de pagos del inicial (separación, firma, cuotas, pagos adicionales y saldo a la entrega), co-comprador, borradores y promesa de compraventa en PDF. <!-- constructora -->
- **Pagos** — Pagos en RD$ o US$ con la tasa del día (Divisa o manual), Zelle, comprobante adjunto, depósitos por confirmar y anulación con el código de un dueño o administrador. <!-- constructora -->
- **Plan de pagos** — El plan se puede reacomodar por tramos o cuota por cuota, y queda el historial de versiones. <!-- constructora -->
- **Prospectos** — Lista de prospectos con asignación al equipo; una solicitud desde la web crea el prospecto y avisa por correo y WhatsApp. <!-- constructora -->
- **Comisiones y vendedores** — Comisión por venta según la regla del proyecto, pago individual o en lote con comprobante, y ficha de cada vendedor (del equipo o externo, sin usuario). <!-- constructora -->
- **Impresos y avisos** — Balance de cuotas, estado del cliente, recibo de pago y comprobante de comisión en PDF; aviso al comprador por correo o WhatsApp al recibir un pago y recordatorio antes del vencimiento. <!-- constructora -->
- **Página pública** — Página de disponibilidad del proyecto, con galería y formulario de solicitud, y una API pública con clave para la web de la constructora. <!-- constructora -->

### Mejorado

- **Recibo de pago** — El recibo de oficina sale en carta (ya no en media carta); el ticket de 80 mm sigue disponible para la impresora térmica. <!-- impresos-tamanos -->
- **Imprimir** — Cada botón de imprimir trae su menú de tamaños, Carta o Ticket 80 mm: recibo, balance de cuotas, tabla de amortización, comprobante de desembolso, compromiso de pago y cierre de caja. <!-- impresos-tamanos -->
- **Constructora** — El recibo de pago, el balance de cuotas y el comprobante de comisión también salen en ticket de 80 mm. <!-- impresos-tamanos -->

<details>
<summary>Interno</summary>

- App `apps.constructora` (módulo por tenant con `Tenant.modules` y `ModuleEnabled`), 65 códigos de permiso, matriz de autorización por ruta y barrido 404 con el módulo apagado.
- API pública `/api/public/v1/` con `X-CrediFlux-Key`, CORS por orígenes del tenant y topes por clave, IP y tenant; guía en `docs/constructora/api-publica.md`, despliegue en `docs/constructora/despliegue.md`.
- Tasa de referencia de divisa.do en el schema `public` (`DIVISA_API_KEY` sólo en el entorno), cuentas y movimientos de banco en caja, autorización TOTP común (`apps/users/totp_authorization`).
- `SellerProfile`: ventas y comisiones apuntan al vendedor, no al usuario. Comando `constructora_demo` (con `--produccion` sólo entra en la empresa de demostración).
- Frontend en `app/constructora/**`, `app/settings/constructora` y `/disponibilidad`; e2e `tests/e2e/constructora.spec.ts`. Tablas densas dentro de un recuadro llevan `cf-table-box`.
- Queda sin ejecutar el Plan 4 (una cuenta con varias empresas). Rama `feat/constructora`, de 7a95babe a b834a4d9.
- `?formato=carta|ticket` en `amortization-pdf`, `disbursement-ticket`, `promise-ticket` (estas dos siguen en ticket si no viene) y en los PDF de Constructora (`balance.pdf`, `receipt.pdf` de pago y de comisión); `media-carta` se sigue aceptando en el recibo y sale en carta.
- Los tickets de Constructora usan la base de ticket de préstamos (WeasyPrint, `printing/constructora/*.html`); los de carta siguen en ReportLab.
- Contrato, pagaré, intimación, estado de cuenta, estado del cliente, promesa y simulación siguen sólo en carta. Commits 44aae1fd y b740b02d.

</details>

## v1.2.0 — 10 de diciembre de 2026

### Mejorado

- **Diseño nuevo** — Recibos (media carta y ticket de 80 mm), balance, estado de cuenta, contrato, pagaré, intimación, desembolso, compromiso de pago, amortización, simulación de la calculadora y cierre de caja se imprimen con el diseño nuevo. <!-- impresos -->
- **Moneda** — Cada impreso usa la moneda de su préstamo, pago o caja; el estado de cuenta da un total por moneda y el cierre de caja avisa de las otras monedas que no cuentan en el cuadre. <!-- impresos -->
- **Estado de cuenta** — Quien lo pide puede incluir los préstamos en incumplimiento. <!-- impresos -->
- **Copias** — La primera impresión de un recibo es el original; cada reimpresión sale con la marca «COPIA» y su número, fecha y hora. El detalle del pago dice cuántas veces se imprimió y quién lo hizo la última vez. <!-- impresos -->
- **Recibos reversados** — Se imprimen con el sello «REVERSADO». <!-- impresos -->
- **Préstamos** — Un pago, su recibo y sus cuotas quedan en la moneda del préstamo (US$, € o RD$) y no se mezclan con la moneda por defecto de la financiera. <!-- moneda-por-objeto -->
- **Préstamos** — La lista y el detalle de préstamos, los pagos, el registro de pago y el diálogo de reverso muestran cada monto con el símbolo de su préstamo o su pago. <!-- moneda-por-objeto -->
- **Préstamos** — Los recordatorios de WhatsApp, los contratos (con el monto en letras y la mora fija), los recibos y estados de cuenta en PDF, los errores de monto y la búsqueda global nombran la moneda del préstamo, el pago o la cuota. <!-- moneda-por-objeto -->
- **Clientes y cobranza** — La ficha del cliente, las gestiones y recordatorios de cobro, el cobrador y la caja muestran cada monto con la moneda de su préstamo o su sesión; el ingreso del cliente se muestra y se edita en la moneda en que se guardó, y los movimientos manuales de caja se registran en la moneda de la sesión. <!-- moneda-por-objeto -->
- **Calculadora** — Si la financiera presta en más de una moneda, la calculadora deja elegir en cuál simular; los montos, la tabla, el texto de WhatsApp y el PDF salen con el símbolo de esa moneda. <!-- moneda-por-objeto -->
- **Préstamos** — Si la financiera presta en más de una moneda, el préstamo nuevo deja elegir en cuál prestar; el monto se valida con los topes de esa moneda, las cuotas y la revisión salen con su símbolo, y «Crear préstamo con estos términos» de la calculadora trae la moneda elegida. <!-- moneda-por-objeto -->
- **Asistente de IA** — Las herramientas del asistente dan el ingreso, los préstamos y las cuotas de un cliente en su moneda, y la calculadora usa la moneda por defecto de la financiera. <!-- moneda-por-objeto -->
- **Contratos** — Un contrato en US$ o € ya no dice «moneda de curso legal»: dice «en dólares estadounidenses» (o en euros); en pesos sigue diciendo «moneda de curso legal». Las libras se escriben en femenino («VEINTIUNA LIBRAS ESTERLINAS») y una mora fija sin monto en la moneda del préstamo sale como «sin recargo». <!-- moneda-por-objeto -->
- **Caja** — La caja abre en la moneda por defecto de la financiera (la que muestra la pantalla), y el cierre con lo contado, lo esperado y la diferencia queda en esa misma moneda. <!-- moneda-por-objeto -->
- **Préstamos** — Editar el valor de una garantía conserva la moneda en que se registró. <!-- moneda-por-objeto -->

### Corregido

- **Listas** — Las listas de préstamos, pagos y clientes muestran los totales y el balance por moneda, sin sumar dólares con pesos. <!-- moneda-totales -->
- **Mora** — El tablero de mora da el vencido, la mora y el porcentaje de cartera de cada moneda por separado. <!-- moneda-totales -->
- **Tableros** — El tablero del gerente y el de cobranza traen un selector de moneda y abren en una moneda que tenga datos; los porcentajes (PAR, eficiencia) se calculan dentro de la moneda elegida. <!-- moneda-totales -->
- **Páginas que suman** — Las pantallas que sumaban en el navegador ahora agrupan por moneda y muestran un total para cada una. <!-- moneda-totales -->
- **Caja** — El cierre cuenta sólo la moneda de la sesión en el esperado y la diferencia; lo cobrado en otras monedas sale aparte en «Otras monedas en caja», con el neto por moneda, y no descuadra la caja. <!-- moneda-totales -->
- **Clientes** — El estado de cuenta del cliente separa los saldos por moneda. <!-- moneda-totales -->
- **DGII** — El reporte 607 sólo incluye pagos en pesos y avisa que los pagos en otra moneda necesitan conversión. <!-- moneda-totales -->
- **Asistente de IA** — Las cifras del asistente se dan por moneda y no se mezclan. <!-- moneda-totales -->
- **Análisis de riesgo** — Si el cliente tiene deudas en una moneda distinta a la de su ingreso, el asistente ya no recomienda aprobar: avisa que esas deudas hay que revisarlas a mano. La ficha del cliente también muestra esas cuotas, aunque no se pueda calcular la cuota sobre el ingreso. <!-- moneda-totales -->
- **Porcentajes** — El % de mora de las estadísticas, el % de cada forma de pago y la tasa de recuperación de los reportes de cobranza usan la moneda que tiene datos: ya no salen en 0 % cuando todo está en dólares. <!-- moneda-totales -->

<details>
<summary>Interno</summary>

- PDF con plantillas Django + WeasyPrint (`apps/core/printing/`, `backend/templates/printing/`); ReportLab ya no se usa para estos documentos. La imagen del backend necesita pango/harfbuzz/fontconfig (`docker/backend/Dockerfile`): el despliegue reconstruye la imagen.
- Log append-only `ImpresionDocumento` (migración `loans/0038`): una fila por impresión; las del superusuario son `de_soporte` y no gastan el original. Pensado también para el impreso del e-CF cuando exista.
- Las fuentes ABC Whyte van incrustadas en los PDF; la licencia es de Juan (OK 10-dic).
- Los serializers exponen `currency` en cuota, pago (y cada línea de su reparto), garantía, condonación, gestión de cobro, movimiento y sesión de caja.
- `money()` exige la moneda como segundo argumento; los totales de dashboard y cliente usan la moneda por defecto con la marca `parte 2: total por moneda`.
- Los textos del backend usan `formato_monto`, `simbolo_moneda` y `nombre_moneda_letras` con la moneda del objeto; el monto en letras de un contrato en pesos dice «PESOS DOMINICANOS».
- `POST /api/loans/calculate/` y `/calculate/pdf/` aceptan `currency` (por defecto la de la financiera; 400 si no está admitida). `LoanPolicy` (frontend) tipa `allow_multiple_currencies`, `supported_currencies` y `currency_limits`, y `monedasAdmitidas(policy)` calcula la lista.
- `POST /api/loans/` respeta `principal_amount_currency` (400 si la financiera no la admite); una cuota sin moneda toma la del préstamo y una en otra moneda da 400. El asistente manda la moneda en el préstamo y en `/calculate/`; `/loans/new` lee `?currency=`.
- Comando `revisar_monedas` (`python manage.py revisar_monedas [--schema <nombre>] [--corregir]`): lista los pagos, líneas de reparto, cuotas, condonaciones, promesas y movimientos de caja con préstamo cuya moneda no es la de su préstamo; con `--corregir` reescribe el código de moneda sin convertir cifras; un `--schema` desconocido es error.
- Contratos: variable `{{moneda_curso}}` (`moneda_curso()` en `utils_contracts.py`); loans 0037 cambia la frase «moneda de curso legal» por la variable en las plantillas que aún la tienen (las demás no se tocan) y añade la variable a la ayuda de `ContractTemplate.content`. `amount_to_words_es` concuerda en femenino según `moneda_femenina()`.
- Caja: `open` crea la sesión con `Money(monto, tenant.default_currency)`, `close` escribe contado, esperado y diferencia en la moneda de la sesión, y un movimiento manual toma la moneda de su sesión.
- Despliegue: tras desplegar, correr `revisar_monedas` en producción primero sin `--corregir`, revisar el listado y sólo entonces repetirlo con `--corregir`.
- Forma `Montos` de un total en la API: `{"DOP": "1200000.00", "USD": "15000.00"}`, con la moneda por defecto primero y luego por código; sin datos, `{}`.
- Los tableros aceptan `?moneda=XXX` y responden `monedas` (las que tienen datos, la por defecto siempre) y `moneda` (la usada); sin parámetro, o si la moneda por defecto no tiene datos, cae en la primera moneda con datos.
- Los montos negativos se escriben «−US$ …» (signo antes del símbolo).
- El reporte DGII excluye los pagos en otra moneda; Juan decidió (10-dic) que cada empresa elija en su configuración entre excluirlos o convertirlos (ajuste aún sin construir).
- `moneda_con_datos` (backend, `apps/core/montos.py`) y `monedaConDatos` (frontend, `lib/utils/montos.ts`) eligen la moneda de un KPI en porcentaje: la por defecto si tiene datos y, si no, la primera con datos.
- «Cuotas de hoy» cuenta las cuotas y las cobradas de todas las monedas; los montos y las filas son de la moneda elegida. `eficiencia()` y `cuotas_hoy()` exigen la moneda.
- Los dos endpoints de estadísticas (de préstamos y de clientes) devuelven totales con la forma `Montos`.
- Despliegue: cerrar las sesiones de caja abiertas antes de desplegar en las financieras cuya moneda por defecto no es DOP.

</details>

## v1.1.0 — 9 de diciembre de 2026

### Nuevo

- **Clientes** — Alta del cliente en cinco pasos con el diseño nuevo: busca la cédula en el padrón de la JCE y cada error se marca en su paso. Se añaden estado civil, sector, municipio, referencias, ingreso mensual, lugar de nacimiento y tipo de vivienda; el correo pasa a ser opcional y los teléfonos de RD se escriben sin +1. <!-- f3a-clientes-prestamos -->
- **Clientes** — Lista, ficha y edición nuevas: cada fila enseña los préstamos del cliente, su balance, su último pago y su mora, y la lista se ordena por cualquier columna. <!-- f3a-clientes-prestamos -->
- **Préstamos** — Solicitud en seis pasos con el contrato a la vista antes de crearla; lista con los indicadores de la cartera y la pestaña «Por desembolsar»; expediente del préstamo con su contrato y un cronograma que cabe sin barra horizontal. <!-- f3a-clientes-prestamos -->
- **Préstamos** — Crear un cliente o un préstamo ya no falla cuando una fecha o un número opcional se deja vacío, y el préstamo se crea junto con su contrato. Sus totales y las fechas de sus cuotas salen del mismo cálculo que la calculadora. <!-- f3a-clientes-prestamos -->
- **Contratos** — Cada financiera nueva trae los modelos de contrato de CrediFlux, sin quitarle el «por defecto» a la plantilla propia; si no hay plantilla, el préstamo lo dice claro. Un contrato sin cronograma dice las cuotas y la última fecha en vez de «N/A». <!-- f3a-clientes-prestamos -->
- **Configuración** — Las tasas de la política de préstamos se leen en % mensual y, si la financiera no pone tope, no lo hay. <!-- f3a-clientes-prestamos -->
- **Pagos** — Cada pago se reparte cuota por cuota (mora, interés y capital) y el recibo enseña cuánto fue a cada cuota; antes de cobrar se ve el reparto. Lo que sobra se abona a capital desde la última cuota y le condona su interés; un pago mayor que lo necesario para saldar se rechaza, igual que una fecha de pago futura. <!-- f3b-pagos -->
- **Pagos** — Lista, registrar y detalle del pago con el diseño nuevo: indicadores del mes, filtros por mes, cobrador y cédula, orden por cualquier columna, exportación, búsqueda del préstamo, atajos de monto y envío del recibo por WhatsApp. El detalle dice el efecto del pago en el préstamo y su historial, y desde ahí se revierte con autorización. <!-- f3b-pagos -->
- **Configuración** — Cada financiera elige cómo se reparten los pagos: el orden de mora, interés y capital, cuota por cuota o por concepto, y qué hacer con el sobrante (abonar a las últimas cuotas o adelantar cuotas). El cambio no toca los pagos ya registrados. <!-- f3b-pagos -->
- **Préstamos** — Condonar la mora, toda o una parte, desde el préstamo o al registrar un pago, con un motivo y el código del dueño o de un administrador; la condonación se puede anular y queda en la bitácora. Cobros, cartera, reportes y cuotas vencidas ya restan la mora condonada. <!-- f3b-pagos -->
- **Contratos** — La cláusula de mora del contrato y del pagaré dice la política de la financiera: el porcentaje en letras y en cifra, el monto fijo, los días de gracia o que no hay mora. <!-- f3b-pagos -->
- **Pagos** — Una cuota con mora pendiente ya no queda como pagada aunque su capital y su interés lo estén, y el préstamo no se salda mientras deba mora. <!-- f3b-pagos -->
- **Dashboard** — Dashboard de Gerencia con la salud de la cartera (cartera bruta, antigüedad de la mora, PAR por saldo, eficiencia de cobro, programado contra cobrado y composición), lo que requiere atención y el cobro del día. Cobranza tiene su propio dashboard con la cola de gestiones priorizada, la mora por tramo y las promesas de la semana. Cada quien ve el de su rol, y cada bloque sólo si tiene permiso para sus datos. <!-- f3b2-calculadora-dashboard -->
- **Calculadora** — Calculadora nueva que compara en vivo los métodos de cálculo, enseña de qué se compone la cuota y la tabla de amortización; la simulación se descarga en PDF, se manda por WhatsApp o se convierte en un préstamo con los mismos términos. La tasa y los gastos se validan antes de calcular. <!-- f3b2-calculadora-dashboard -->
- **Pagos** — Saldar un préstamo antes de tiempo cobra completas las primeras cuotas que fije su contrato (la cláusula de indemnización del pagaré; 6 por defecto para contratos nuevos). Cada préstamo guarda el mínimo que dice su propio contrato, así que cambiar el de la financiera no toca los préstamos existentes. <!-- f3b2-calculadora-dashboard -->
- **Pagos** — Quien pide revertir un pago o condonar mora no puede autorizarlo con su propio código, salvo el dueño. Si no hay a quién pedírselo, el aviso dice que lo pida al dueño o a otro administrador. <!-- f3b2-calculadora-dashboard -->
- **Configuración** — Se quita «Pago anticipado» y su penalidad, que ningún cálculo usaba; las cuotas mínimas al saldar pasan a «Saldo anticipado». <!-- f3b2-calculadora-dashboard -->
- **Móvil** — En el teléfono, el inicio enseña los indicadores en cifras cortas, lo que hay que cobrar hoy y lo que requiere atención; las listas de clientes y préstamos van en filas fáciles de tocar. <!-- f3c-movil -->
- **Móvil** — La ficha del cliente tiene llamada y WhatsApp a un toque, sus indicadores y sus préstamos; el préstamo enseña el balance, las cuotas en filas y las acciones fijas abajo. <!-- f3c-movil -->
- **Móvil** — Registrar un pago en el teléfono: atajos de monto, método de pago en un selector, botón fijo abajo y la flecha de atrás vuelve al préstamo. La lista de clientes dice los días de atraso. <!-- f3c-movil -->
- **Móvil** — Las vistas del teléfono funcionan en tema oscuro, los campos ya no hacen zoom al tocarlos y los botones tienen tamaño de dedo. <!-- f3c-movil -->
- **Cobros** — Pantalla de mora nueva con toda la cartera vencida (no sólo la primera página): vencido, cuotas, mora, última gestión, promesa y cobrador de cada préstamo, por tramo de atraso, con búsqueda por cliente, teléfono o número de préstamo, y también en el teléfono. <!-- f4a-equipo-mora -->
- **Cobros** — Cada préstamo puede tener su cobrador asignado; un supervisor los asigna o los quita en lote. Los préstamos sin cobrador, o con uno inactivo, se ven aparte. <!-- f4a-equipo-mora -->
- **Equipo** — Equipo con el diseño nuevo: búsqueda, filtros por rol y estado, si cada usuario tiene la verificación en dos pasos y su rol. Dar de alta un usuario con cualquier rol de la financiera (el usuario es opcional: entra con su correo) y ver lo que podrá hacer. <!-- f4a-equipo-mora -->
- **Equipo** — En el detalle del usuario, el administrador le fija una contraseña temporal: cierra sus sesiones abiertas y lo desbloquea si estaba bloqueado. <!-- f4a-equipo-mora -->
- **Roles** — Roles y permisos por módulo con el diseño nuevo: crear o duplicar un rol, devolver uno del sistema a sus permisos de fábrica y eliminar uno pasando sus usuarios a otro rol. <!-- f4a-equipo-mora -->
- **Configuración** — Índice nuevo con el estado de cada sección a la vista (tasas y mora, facturación, roles, equipo, 2FA, RNC, logo, canales) y «Requiere atención» cuando algo falta: dueño o administradores sin verificación en dos pasos, secuencia de comprobantes por agotarse o NexConnect sin API key. <!-- f4b-configuracion -->
- **Políticas de préstamos** — Nueva página con valores por defecto, límites, mora, requisitos, aprobación y desembolso, pagos y recordatorios. Cada cambio se ve con su «Antes:» y se guarda o descarta desde una barra; al lado, el préstamo típico con la política escrita y cuántos préstamos vivos quedarían fuera de los topes nuevos. <!-- f4b-configuracion -->
- **Políticas de préstamos** — Varias monedas: la moneda por defecto, las otras en que la financiera presta y los montos (topes y mora fija) de cada moneda. Un préstamo en otra moneda se valida y cobra su mora fija en su moneda, y el préstamo nuevo enseña los montos de la política con el símbolo de la moneda por defecto. <!-- f4b-configuracion -->
- **Políticas de préstamos** — «Gracia antes del primer pago»: los días que la financiera da antes de la primera cuota, que usan el préstamo nuevo y el desembolso. <!-- f4b-configuracion -->
- **Facturación electrónica** — Página nueva: NexConnect, DGII directo o sin facturación, el ambiente, la API key con sólo sus últimos 4 caracteres a la vista y una prueba de conexión que dice cuánto tardó y el último e-CF. No deja pasar a producción con una key de prueba. <!-- f4b-configuracion -->
- **Mi perfil y Seguridad** — Páginas propias, desde el menú de usuario y sin necesitar permiso de configuración: foto, datos y avisos por correo; contraseña, verificación en dos pasos y la 2FA del equipo. Cambiar la contraseña avisa que cierra todas las sesiones y pide entrar con la nueva. <!-- f4b-configuracion -->
- **Organización, Apariencia y Canales** — Cada una en su página: razón social, RNC, dirección, logo y contacto; color de la financiera, tema por defecto y logo en recibos; WhatsApp y correo para clientes y equipo. <!-- f4b-configuracion -->
- **Configuración** — Subir o quitar el logo ya no borra lo escrito sin guardar en Organización, guardar un secreto en Canales ya no deja un cambio fantasma, y Políticas y Facturación ya no se salen de la pantalla en el teléfono. <!-- f4b-configuracion -->

### Corregido

- **Sesión** — Un fallo pasajero al abrir la app (el servidor ocupado, un error momentáneo o sin conexión) ya no cierra la sesión; sólo se cierra si de verdad venció o se revocó. <!-- arreglos-sesion-movil -->
- **Móvil** — La última fila de las listas ya no queda tapada por el botón del asistente, y el método de pago cabe en una sola fila aun en teléfonos pequeños. <!-- arreglos-sesion-movil -->
- **Préstamos** — El asistente de nuevo préstamo muestra el monto, la cuota, el cronograma, los totales, el tope de la política y el valor de las garantías con el símbolo de la moneda por defecto de la financiera, no siempre con RD$. <!-- moneda-prestamo-nuevo -->
- **Préstamos** — El ingreso mensual del cliente y del garante se ve con el símbolo de su propia moneda, y el ingreso del garante creado desde el asistente se guarda en la moneda por defecto de la financiera. <!-- moneda-prestamo-nuevo -->
- **Préstamos** — El diálogo para condonar mora (y el de anular una condonación) usa la moneda del préstamo en los montos y en el campo del monto. <!-- moneda-prestamo-nuevo -->

<details>
<summary>Interno</summary>

- F3a núcleo (plan `docs/superpowers/plans/` 7931bc6; rama `feat/f3-nucleo`, 30 commits hasta ed87d3d, más 9770159 y fc6cc33): piezas comunes F3 (errores de API, payload limpio, PageHeader, Stepper, KpiStrip, pestañas), conteos y KPI de cartera en la BD sin N+1, una sola regla de días de mora, orden en el servidor con desempate por pk, respuestas viejas descartadas en las listas.
- Migraciones: tenants 0022 (tasas a % mensual, topes por defecto nulos, campo por campo; no reversible: rollback = restaurar el dump), modelos de contrato sembrados al crear la financiera (dcc1535), help_text de plantillas. Runbook `docs/deployment/VPS.md` §7c (foto de la política antes y después de la 0022, re-siembra del demo con `--reset` confirmado).
- Siembra del demo con los servicios reales y e2e cliente → préstamo → aprobar → firmar → desembolsar (b7a83f5, 65da63a). `.cf-tabs` sin barra vertical (9770159).
- F3b-1 (rama `feat/f3-pagos`, 1d5e4bc..eef347a, unida a `feat/f3-ui` por fast-forward con f20a926): `PaymentAllocation` (líneas por cuota, RESTRICT hacia la cuota), cuotas y saldo reconstruidos desde las líneas, `PoliticaReparto` por financiera, vista previa, KPIs/filtros/CSV, recibo por cuota, `LateFeeWaiver` (se anula, no se borra) con permiso `late_fees.waive` (users 0012 lo da a los roles con `payments.void`), autorización TOTP compartida con el reverso, `{{mora_clausula}}` desde `policy_for(tenant)` (loans 0033 sólo en copias sin editar).
- Despliegue: runbook `docs/deployment/VPS.md` §7d — parar backend/celery/celery-beat, migrar y correr `backfill_payment_allocations` (dry-run primero) antes de cobrar; sin el respaldo los pagos viejos dejan de contar. Al unir con `feat/constructora`: `makemigrations users --merge` (dos 0012).
- e2e `flujo-pago` (f9b3f21); demo con préstamo en mora.
- F3b-2 (54a7eec..2dc044e) y mínimo al saldar por préstamo (f20a926): servicios `portfolio.py` y `collections_desk.py`, endpoints `/api/loans/dashboard/{manager,collections}/` recortados por permiso, piezas KPI/gráficos accesibles, calculadora con alemán = saldo insoluto en el backend.
- `Tenant.early_payoff_min_installments` (tenants 0024) y `Loan.early_payoff_min_installments` fijado desde la cláusula SEXTO del contrato al generarlo, firmarlo y desembolsarlo; loans 0034 (`{{clausula_saldo_anticipado}}`) y 0035 (N del contrato de cada préstamo existente; 0 sin contrato o con el genérico, incluidos los importados de SEANE).
- e2e `dashboard-calculadora`; demo con gestiones y promesas (f65ca22).
- F3c (rama `feat/f3-movil`, 032bc61..4765aae): piezas `components/mobile/` (m-* con tokens, `MSticky`, `montoCorto`), `days_in_arrears` en la lista de clientes, `InicioMovil` sobre el endpoint de Gerencia, balance de capital = principal − Σ principal_paid, `/loans?status=pending`.
- `cf-root` en cada `<main>` móvil para el tema oscuro; campos a 16 px y botones sm de 44 px en móvil.
- e2e `movil.spec.ts` (recorrido en teléfono) y specs viejos al día (83c6130).
- F4a (rama `feat/f4a-equipo`, 55d068f..a265e72): `Loan.collector` (loans 0036; elegible = activo con `collections.mobile`, asignar en lote con `collections.supervise`, `?collector=`), tablero `/api/loans/overdue-board/`, equipo con `can_manage` del servidor, roles de fábrica con restablecer y borrar reasignando.
- Demo con `cobrador@demo.com` (clave aleatoria, el dueño la fija desde Equipo), 3 préstamos en mora y el rol «Supervisor de zona». e2e `equipo-roles-mora.spec.ts`.
- Pendiente: forzar el cambio de clave tras el reinicio, `?collector=none` aún cuenta cobradores inactivos, el bloqueo de 2FA no se limpia al reiniciar, `is_staff=True` en el alta.
- F4b (rama `feat/f4b-config`, 8ecbc9b..7a71890, 30 commits): `/api/tenants/settings-summary` con alertas recortadas por permiso, `currency_limits` por moneda (tenants 0025; montos no finitos, con más de 2 decimales o desbordados dan 400), `default_loan_type` education → student (tenants 0026), `policy-impact` de los topes sobre préstamos vivos, e-CF con pista de key y latencia, `/settings/general` redirige.
- Despliegue: revisar financieras con `default_currency` ≠ DOP, con `default_grace_period_days` ≠ 0 (ahora se usa) y con mora fija + multimoneda (préstamos en otra moneda sin monto de mora → sin cargo fijo). Se quita `DEFAULT_TIMEZONE` (7a71890).
- Pendiente: «RD$» fijo restante en el préstamo nuevo, la moneda vieja no se admite sola al cambiar la por defecto, la gracia sólo llega con `settings.view` y `first_payment_date` no se persiste, contratos con `policy_for` sin moneda, `Tenant.timezone` por defecto New_York, nav lateral de políticas sin scroll-spy. e2e `configuracion.spec.ts`.
- 544ca81: el perfil al cargar sólo cierra la sesión con 401/403; un 429, 5xx o fallo de red ya no manda el refresh a la lista negra.
- f3fa5e2: `.m-content` reserva 152 px, `.m-seg` en una fila (texto clamp 11–13 px, probado a 320 y 375); e2e con proyecto `sesion` (un login por corrida, `frontend/playwright/.auth/sesion.json` ignorado) y tope `user` 3000/min sólo en `development.py`, así escritorio y móvil corren juntos.
- Frontend: `simboloPolitica` (schema.ts) se exporta y lo usan page.tsx y los pasos Prestamo, Terminos, Garantias, Garantes y Revision; Cliente y Revision usan `simboloMoneda(monthly_income_currency ?? 'DOP')`; `WaiveLateFeeDialog` y `VoidLateFeeWaiverDialog` reciben `currency` (loans/[id] y payments/new lo pasan desde `loan.currency`).
- Backend: `monthly_income_currency` de sólo lectura en CustomerSerializer, CustomerListSerializer y GuarantorSerializer; `currency` (la del monto principal) en LoanSerializer y LoanListSerializer; `GuarantorSerializer.create` guarda el ingreso en `tenant.default_currency` (como el valor de las garantías); `update` no cambia la moneda guardada.
- Pruebas: vitest (asistente con USD por defecto e ingreso en EUR, diálogo de condonar con USD) y pytest en `apps/loans/tests/test_guarantor_ingreso.py`.

</details>

## v1.0.0 — 29 de octubre de 2026

Primera versión con número: lo que CrediFlux hacía en producción ese día.

### Nuevo

- **Acceso** — Cada financiera se registra en cuatro pasos y tiene su propia dirección. Para entrar se escribe esa dirección; el dueño y los administradores confirman con la verificación en dos pasos. Recuperar la contraseña por correo, con los requisitos de la nueva a la vista. <!-- v1-acceso -->
- **Clientes** — Ficha del cliente con datos personales, de contacto y de trabajo; la cédula se busca en el padrón de la JCE y rellena nombre, apellidos y fecha de nacimiento, y el RNC se busca en la DGII. <!-- v1-clientes -->
- **Préstamos** — Solicitud, aprobación, desembolso y tabla de cuotas, dentro de los topes de la política de la financiera; contrato desde la plantilla de CrediFlux con montos en letras y firma del cliente por enlace; calculadora de préstamos. <!-- v1-prestamos -->
- **Pagos y caja** — Pagos con recibo, caja con apertura y cierre, y reverso de un pago con motivo y el código del dueño o de un administrador, en la bitácora. <!-- v1-pagos-caja -->
- **Cobros** — Mora calculada cada día, recordatorios y avisos de mora por WhatsApp con plantillas aprobadas por Meta y vista de cobros del día para el cobrador. <!-- v1-cobros -->
- **Facturación electrónica** — Emitir e-CF por NexConnect desde la factura, consultar su estado y anularlos con nota de crédito (E34). <!-- v1-facturacion -->
- **Equipo y roles** — Roles propios de cada financiera con sus permisos; la pantalla de acceso denegado dice qué permiso falta. <!-- v1-equipo -->
- **Apariencia** — Diseño nuevo, tema claro, oscuro o el del sistema, y barra inferior con «Cobrar» en el teléfono. <!-- v1-apariencia -->

<details>
<summary>Interno</summary>

- Producción en el VPS con `docker-compose.prod.yml` (f8b47fc) y, el 29 de octubre, F0+F1+F2 del overhaul (fa908ea): tokens y componentes del design system, AppShell, pantallas de acceso, roles por financiera con 50 permisos y matriz de autorización, 2FA obligatoria para dueño y administradores, reverso con TOTP, padrón de la JCE en el esquema público (`load_padron_jce`) y auditorías de seguridad run-1 a run-7.
- Encima, ese mismo día: `Tenant.require_2fa` para apagar la 2FA obligatoria en la financiera demo, sólo desde el admin de la plataforma (df23a02).
- Migración de Next.js a Vite + React Router y de requirements a uv; pytest contra Postgres real.

</details>
