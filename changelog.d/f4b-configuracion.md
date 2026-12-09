---
id: f4b-configuracion
tipo: nuevo
area: Configuración
---

## Changelog

- **Configuración** — Índice nuevo con el estado de cada sección a la vista (tasas y mora, facturación, roles, equipo, 2FA, RNC, logo, canales) y «Requiere atención» cuando algo falta: dueño o administradores sin verificación en dos pasos, secuencia de comprobantes por agotarse o NexConnect sin API key.
- **Políticas de préstamos** — Nueva página con valores por defecto, límites, mora, requisitos, aprobación y desembolso, pagos y recordatorios. Cada cambio se ve con su «Antes:» y se guarda o descarta desde una barra; al lado, el préstamo típico con la política escrita y cuántos préstamos vivos quedarían fuera de los topes nuevos.
- **Políticas de préstamos** — Varias monedas: la moneda por defecto, las otras en que la financiera presta y los montos (topes y mora fija) de cada moneda. Un préstamo en otra moneda se valida y cobra su mora fija en su moneda, y el préstamo nuevo enseña los montos de la política con el símbolo de la moneda por defecto.
- **Políticas de préstamos** — «Gracia antes del primer pago»: los días que la financiera da antes de la primera cuota, que usan el préstamo nuevo y el desembolso.
- **Facturación electrónica** — Página nueva: NexConnect, DGII directo o sin facturación, el ambiente, la API key con sólo sus últimos 4 caracteres a la vista y una prueba de conexión que dice cuánto tardó y el último e-CF. No deja pasar a producción con una key de prueba.
- **Mi perfil y Seguridad** — Páginas propias, desde el menú de usuario y sin necesitar permiso de configuración: foto, datos y avisos por correo; contraseña, verificación en dos pasos y la 2FA del equipo. Cambiar la contraseña avisa que cierra todas las sesiones y pide entrar con la nueva.
- **Organización, Apariencia y Canales** — Cada una en su página: razón social, RNC, dirección, logo y contacto; color de la financiera, tema por defecto y logo en recibos; WhatsApp y correo para clientes y equipo.
- **Configuración** — Subir o quitar el logo ya no borra lo escrito sin guardar en Organización, guardar un secreto en Canales ya no deja un cambio fantasma, y Políticas y Facturación ya no se salen de la pantalla en el teléfono.

## Novedad

Configuración se rehízo. El índice dice de un vistazo cómo está cada parte y avisa lo que requiere atención, como un administrador sin verificación en dos pasos o comprobantes por agotarse. En Políticas de préstamos cada cambio enseña cómo estaba antes, se guarda de una vez y, al lado, se ve el préstamo típico y cuántos préstamos vivos quedarían fuera de los topes nuevos. La financiera puede prestar en varias monedas, cada una con sus propios montos, y fijar los días de gracia antes del primer pago. Facturación electrónica, Organización, Apariencia y Canales tienen su propia página, y Mi perfil y Seguridad se abren desde su menú de usuario.

## Interno

- F4b (rama `feat/f4b-config`, 8ecbc9b..7a71890, 30 commits): `/api/tenants/settings-summary` con alertas recortadas por permiso, `currency_limits` por moneda (tenants 0025; montos no finitos, con más de 2 decimales o desbordados dan 400), `default_loan_type` education → student (tenants 0026), `policy-impact` de los topes sobre préstamos vivos, e-CF con pista de key y latencia, `/settings/general` redirige.
- Despliegue: revisar financieras con `default_currency` ≠ DOP, con `default_grace_period_days` ≠ 0 (ahora se usa) y con mora fija + multimoneda (préstamos en otra moneda sin monto de mora → sin cargo fijo). Se quita `DEFAULT_TIMEZONE` (7a71890).
- Pendiente: «RD$» fijo restante en el préstamo nuevo, la moneda vieja no se admite sola al cambiar la por defecto, la gracia sólo llega con `settings.view` y `first_payment_date` no se persiste, contratos con `policy_for` sin moneda, `Tenant.timezone` por defecto New_York, nav lateral de políticas sin scroll-spy. e2e `configuracion.spec.ts`.
