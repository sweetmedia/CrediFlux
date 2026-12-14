---
id: constructora
tipo: nuevo
area: Constructora
---

## Changelog

- **Constructora** — Módulo nuevo y opcional para constructoras e inmobiliarias: se enciende por empresa y, apagado, no aparece en el menú ni cambia nada de préstamos.
- **Proyectos** — Proyectos con torres, tipos de unidad, fotos, plano y precio por piso; mapa de unidades con su estado (disponible, bloqueada, vendida) e inventario.
- **Ventas** — Venta de una unidad con plan de pagos del inicial (separación, firma, cuotas, pagos adicionales y saldo a la entrega), co-comprador, borradores y promesa de compraventa en PDF.
- **Pagos** — Pagos en RD$ o US$ con la tasa del día (Divisa o manual), Zelle, comprobante adjunto, depósitos por confirmar y anulación con el código de un dueño o administrador.
- **Plan de pagos** — El plan se puede reacomodar por tramos o cuota por cuota, y queda el historial de versiones.
- **Prospectos** — Lista de prospectos con asignación al equipo; una solicitud desde la web crea el prospecto y avisa por correo y WhatsApp.
- **Comisiones y vendedores** — Comisión por venta según la regla del proyecto, pago individual o en lote con comprobante, y ficha de cada vendedor (del equipo o externo, sin usuario).
- **Impresos y avisos** — Balance de cuotas, estado del cliente, recibo de pago y comprobante de comisión en PDF; aviso al comprador por correo o WhatsApp al recibir un pago y recordatorio antes del vencimiento.
- **Página pública** — Página de disponibilidad del proyecto, con galería y formulario de solicitud, y una API pública con clave para la web de la constructora.

## Novedad

CrediFlux ahora también sirve para constructoras: un módulo opcional, que se enciende por empresa, lleva los proyectos y sus unidades, las ventas con su plan de pagos del inicial, los pagos en pesos o dólares con la tasa del día, los prospectos, las comisiones de los vendedores y los impresos del comprador. Trae además una página pública de disponibilidad para compartir con los clientes.

## Interno

- App `apps.constructora` (módulo por tenant con `Tenant.modules` y `ModuleEnabled`), 65 códigos de permiso, matriz de autorización por ruta y barrido 404 con el módulo apagado.
- API pública `/api/public/v1/` con `X-CrediFlux-Key`, CORS por orígenes del tenant y topes por clave, IP y tenant; guía en `docs/constructora/api-publica.md`, despliegue en `docs/constructora/despliegue.md`.
- Tasa de referencia de divisa.do en el schema `public` (`DIVISA_API_KEY` sólo en el entorno), cuentas y movimientos de banco en caja, autorización TOTP común (`apps/users/totp_authorization`).
- `SellerProfile`: ventas y comisiones apuntan al vendedor, no al usuario. Comando `constructora_demo` (con `--produccion` sólo entra en la empresa de demostración).
- Frontend en `app/constructora/**`, `app/settings/constructora` y `/disponibilidad`; e2e `tests/e2e/constructora.spec.ts`. Tablas densas dentro de un recuadro llevan `cf-table-box`.
- Queda sin ejecutar el Plan 4 (una cuenta con varias empresas). Rama `feat/constructora`, de 7a95babe a b834a4d9.
