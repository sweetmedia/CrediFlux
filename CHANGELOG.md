# Novedades

Lo que cambió para quien usa CrediFlux, de lo más reciente a lo más antiguo. Se escribe para el personal de la financiera, no para el programador: qué puede hacer ahora o qué dejó de fallar.

Lo mismo se ve dentro del producto, en **`/novedades`** (menú de usuario › Novedades). Las dos vistas salen de la misma lista: este fichero y `frontend/lib/novedades.ts` hablan de las mismas entradas, unidas por el comentario `<!-- id -->` que cierra cada viñeta, y la prueba `frontend/lib/novedades.test.ts` lo comprueba.

Lo que el usuario no nota (pruebas, refactors, planes y diseños) va plegado al final de cada versión, en «Interno».

**Versiones.** Cada despliegue a producción lleva una versión [SemVer](https://semver.org/lang/es/), desde la **v1.0.0** (lo que estaba en producción el 29 de octubre de 2026): MINOR si trae algo nuevo o una mejora, PATCH si sólo corrige, MAJOR si rompe algo que la financiera usaba. Cada versión tiene su tag `vX.Y.Z`. Las entradas no se escriben aquí: cada rama deja la suya en [`changelog.d/`](changelog.d/README.md) y se publican al desplegar.

---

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
