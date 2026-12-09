---
id: f4a-equipo-mora
tipo: nuevo
area: Equipo, roles y mora
---

## Changelog

- **Cobros** — Pantalla de mora nueva con toda la cartera vencida (no sólo la primera página): vencido, cuotas, mora, última gestión, promesa y cobrador de cada préstamo, por tramo de atraso, con búsqueda por cliente, teléfono o número de préstamo, y también en el teléfono.
- **Cobros** — Cada préstamo puede tener su cobrador asignado; un supervisor los asigna o los quita en lote. Los préstamos sin cobrador, o con uno inactivo, se ven aparte.
- **Equipo** — Equipo con el diseño nuevo: búsqueda, filtros por rol y estado, si cada usuario tiene la verificación en dos pasos y su rol. Dar de alta un usuario con cualquier rol de la financiera (el usuario es opcional: entra con su correo) y ver lo que podrá hacer.
- **Equipo** — En el detalle del usuario, el administrador le fija una contraseña temporal: cierra sus sesiones abiertas y lo desbloquea si estaba bloqueado.
- **Roles** — Roles y permisos por módulo con el diseño nuevo: crear o duplicar un rol, devolver uno del sistema a sus permisos de fábrica y eliminar uno pasando sus usuarios a otro rol.

## Novedad

Ahora cada préstamo en mora puede tener su cobrador. La pantalla de mora reúne toda la cartera vencida por tramos, con lo vencido, la mora, la última gestión y la promesa de cada préstamo, y el supervisor reparte los préstamos entre los cobradores en lote. En Equipo se busca y filtra a los usuarios, se ve quién tiene la verificación en dos pasos, se dan de alta con su rol y, si alguien olvida su contraseña, el administrador le pone una temporal. En Roles se crea o duplica un rol, se ajustan sus permisos por módulo y se devuelve un rol del sistema a como venía.

## Interno

- F4a (rama `feat/f4a-equipo`, 55d068f..a265e72): `Loan.collector` (loans 0036; elegible = activo con `collections.mobile`, asignar en lote con `collections.supervise`, `?collector=`), tablero `/api/loans/overdue-board/`, equipo con `can_manage` del servidor, roles de fábrica con restablecer y borrar reasignando.
- Demo con `cobrador@demo.com` (clave aleatoria, el dueño la fija desde Equipo), 3 préstamos en mora y el rol «Supervisor de zona». e2e `equipo-roles-mora.spec.ts`.
- Pendiente: forzar el cambio de clave tras el reinicio, `?collector=none` aún cuenta cobradores inactivos, el bloqueo de 2FA no se limpia al reiniciar, `is_staff=True` en el alta.
