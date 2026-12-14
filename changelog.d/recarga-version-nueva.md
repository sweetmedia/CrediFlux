---
id: recarga-version-nueva
tipo: corregido
area: General
---

## Changelog

- **General** — Si se publica una versión nueva mientras tienes CrediFlux abierto, la página se recarga sola al cambiar de pantalla; ya no sale el error en inglés «Unexpected Application Error».

## Novedad

Cuando publicamos una versión nueva y tenías CrediFlux abierto, al cambiar de pantalla podía salir un error en inglés. Ahora la página se recarga sola con la versión nueva, sin cerrar tu sesión.

## Interno

- `app/route-error.tsx` como `errorElement` de la ruta raíz: un chunk perdido («Failed to fetch dynamically imported module») recarga una vez (marca en `sessionStorage`, 15 s, para no entrar en bucle); cualquier otro error muestra una pantalla propia con «Recargar».
