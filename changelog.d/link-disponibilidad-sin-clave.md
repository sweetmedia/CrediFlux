---
id: link-disponibilidad-sin-clave
tipo: corregido
area: Constructora
---

## Changelog

- **Constructora** — «Copiar link de disponibilidad» ya no copia un enlace que abre «el enlace no es válido» cuando la empresa aún no tiene clave pública: avisa y lleva a crearla. En Configuración el botón dice «Crear clave» mientras no haya una.

## Novedad

Si la constructora todavía no tenía su clave pública, el botón «Copiar link de disponibilidad» copiaba un enlace que no abría. Ahora avisa que falta la clave y lleva a Configuración, donde se crea con un clic.

## Interno

- `app/constructora/projects/[id]/page.tsx`: sin `public_key` no se copia nada (aviso con acción a `/settings/constructora#cs-api`). `PublicApiSection`: «Crear clave» y diálogo propio cuando no hay clave anterior.
