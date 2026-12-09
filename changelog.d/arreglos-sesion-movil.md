---
id: arreglos-sesion-movil
tipo: corregido
area: Sesión
---

## Changelog

- **Sesión** — Un fallo pasajero al abrir la app (el servidor ocupado, un error momentáneo o sin conexión) ya no cierra la sesión; sólo se cierra si de verdad venció o se revocó.
- **Móvil** — La última fila de las listas ya no queda tapada por el botón del asistente, y el método de pago cabe en una sola fila aun en teléfonos pequeños.

## Novedad

Si al abrir CrediFlux el servidor tardaba o la conexión fallaba un momento, la app cerraba la sesión y había que entrar otra vez. Ya no: sólo pide entrar de nuevo cuando la sesión de verdad venció. En el teléfono, la última fila de las listas ya no queda debajo del botón del asistente.

## Interno

- 544ca81: el perfil al cargar sólo cierra la sesión con 401/403; un 429, 5xx o fallo de red ya no manda el refresh a la lista negra.
- f3fa5e2: `.m-content` reserva 152 px, `.m-seg` en una fila (texto clamp 11–13 px, probado a 320 y 375); e2e con proyecto `sesion` (un login por corrida, `frontend/playwright/.auth/sesion.json` ignorado) y tope `user` 3000/min sólo en `development.py`, así escritorio y móvil corren juntos.
