# Entradas de changelog (sin número de versión)

Cada rama que va a producción deja **un archivo aquí**: `changelog.d/<slug>.md`, donde el slug es el
nombre de la rama o de la funcionalidad (`feat/f4b-config` → `f4b-configuracion`). **No escribe
versión ni toca `CHANGELOG.md` ni `frontend/lib/novedades.ts`.** En el despliegue,
`scripts/release/publicar.sh` calcula la versión, escribe esos dos archivos, borra las entradas
publicadas, hace el commit `release: vX.Y.Z (<slugs>)` y crea el tag `vX.Y.Z` (ver
`docs/deployment/VPS.md` §8).

Por qué no se escribe la versión en la rama: las ramas se unen en otro orden del que se crearon, y
dos que escribieran «la siguiente» chocarían (en NexFacturas una PR se renumeró seis veces). La
versión sólo se sabe al desplegar, con todo lo que entra junto.

## Plantilla

```markdown
---
id: mi-rama             # igual que el nombre del archivo, sin .md
tipo: mejora            # nuevo | mejora | corregido | interno
area: Préstamos         # el módulo como lo ve el usuario: «Clientes», «Configuración»…
# mayor: true          # SÓLO si rompe algo que la financiera usaba (sube MAJOR)
---

## Changelog

- **Préstamos** — Lo que el personal de la financiera nota, en sus palabras, en una línea.

## Novedad

El mismo cambio contado para la pantalla de Novedades (`/novedades`): un párrafo.

## Interno

- Lo técnico (va plegado en el CHANGELOG): archivos, migraciones, decisiones, pruebas, commits (a265e72).
```

- **`tipo`** decide la versión: si alguna entrada es `nuevo` o `mejora`, sube MINOR; si todas son
  `corregido` o `interno`, sube PATCH; `mayor: true` sube MAJOR. Una rama con cosas nuevas y
  arreglos es `nuevo` (el tipo es el de lo más importante que trae).
- **`interno`** es para lo que el usuario no nota (pruebas, refactors, despliegue): sólo lleva
  `## Interno` y no sale en Novedades. **Una tanda sólo interna no crea versión** (cada `## vX.Y.Z`
  necesita su novedad visible): espera en `changelog.d/` y sale plegada con la próxima versión.
- **Sin enlaces a GitHub ni a PRs:** el repo es privado y quien usa CrediFlux no podría abrirlos.
  En `## Interno` los commits se citan como texto (`a265e72`).
- **Sin `<!-- … -->`:** la publicación añade a cada viñeta pública la marca `<!-- id -->`, que es lo
  que une el CHANGELOG con `novedades.ts`.
- Cada viñeta de `## Changelog` va en **una sola línea** y empieza con `- **Área** —`.
- Un comentario en la cabecera va tras **dos** espacios (`tipo: nuevo  # …`), para que un `#` dentro
  de un valor («Cuota #2») no se corte.
- Montos con su propio símbolo de moneda (RD$ es el de por defecto, pero no el único); nunca «USD»
  suelto.
- Varias ramas unidas antes de un despliegue salen juntas en la misma versión.

La prueba `frontend/lib/changelog-fragmentos.test.ts` valida estas entradas con `npm test`; sin
escribir nada: `node scripts/release/release.mjs --revisar`.
