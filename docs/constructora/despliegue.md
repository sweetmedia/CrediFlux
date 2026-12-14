# Constructora — checklist de despliegue (interno)

Uso interno del equipo de CrediFlux. No se entrega al cliente (para el cliente está
`api-publica.md`). Repasar antes de activar el módulo en un tenant y, sobre todo, antes de
entregar una clave pública.

## 1. `DRF_NUM_PROXIES` igual a los proxies reales

Los topes por IP de la API pública (`public_api_ip`, `public_inquiry_ip`) toman la IP del cliente de
`X-Forwarded-For` contando `DRF_NUM_PROXIES` saltos desde el final. Verificarlo **en el entorno
real** (no en local), con una petición de prueba y el log de acceso:

- Con un proxy **de más**, la IP que se toma es la del propio proxy: todos los visitantes comparten
  una IP y el tope por IP los bloquea a todos juntos.
- Con un proxy **de menos**, la IP sale de lo que manda el cliente: cualquiera evade el tope
  poniendo otro valor en `X-Forwarded-For`.

Si cambia la cadena de proxies (CDN, balanceador, Sevalla), volver a verificarlo.

## 2. Tareas periódicas

```bash
python manage.py setup_periodic_tasks
```

Crea o actualiza en Celery Beat, entre otras, la tarea de la tasa de cambio
(`apps.constructora.tasks.fetch_reference_rate`, 08:15, 12:15 y 17:15). Sin ella las ventas en otra
moneda se quedan sin tasa de referencia y piden la tasa manual del día.

También registra `constructora.release_expired_holds` (todos los días a las 06:00, hora de Santo
Domingo): recorre los tenants con el módulo `constructora` y cancela las separaciones vencidas **sin
ningún pago** (motivo «Separación vencida: N días sin pago», auditoría sin usuario y con
`automatic: true`). Las vencidas que sí tienen un pago, confirmado o no, no se tocan: la tarea las
cuenta (`pending_review`) y las libera una persona. Vale sólo si el tenant fijó **Días de separación**
(`hold_days`, 1–90) en la configuración; con 0, el valor por defecto, no vence nada. Al encender o
bajar los días de bloqueo, las separaciones viejas sin pago se cancelan en la corrida de las 6:00 a. m.
(la pantalla de configuración avisa cuántas son antes de guardar). Tras desplegar,
correr `setup_periodic_tasks` y comprobar que Celery Beat tiene la tarea.

Registra además `constructora.send_due_reminders` (todos los días a las 09:00, hora de Santo Domingo):
recorre los tenants con el módulo y avisa al comprador de la cuota que vence dentro de
`reminder_days` días (1–15, 3 por defecto), por los canales del proyecto. Sólo actúa en los tenants que
encendieron **Recordatorio de vencimiento** (`reminder_enabled`, apagado por defecto) y respeta el
interruptor de avisos del proyecto y de la venta. No repite: un (cuota, canal) ya `enviado` se salta, y
no hay reintento de días pasados. Tras desplegar, correr `setup_periodic_tasks` y comprobar la tarea.

## 3. `DIVISA_API_KEY` en el entorno

La clave de divisa.do va **sólo** en las variables de entorno del backend y del worker de Celery.
Nunca en el repo, en `.env` versionados, en fixtures, en logs ni en correos. No se escribe aquí ni
en ningún ticket; quien despliega la toma del gestor de secretos.

## 4. Plantillas de WhatsApp del módulo

Con el módulo activo y las credenciales de WhatsApp del tenant completas, sincronizar las plantillas
(`prospecto_nuevo`, `venta_pago_recibido`, `venta_balance`, `venta_recordatorio`):

```bash
python manage.py sync_whatsapp_templates --tenant <schema>
```

Meta tiene que aprobarlas antes de que salgan los avisos; mientras estén pendientes, los envíos por
WhatsApp quedan omitidos (no fallan) y el correo sigue saliendo. `venta_recordatorio` (en Meta: `crediflux_venta_recordatorio`) es una plantilla
nueva (6 variables: nombre, negocio, concepto, unidad, fecha, monto): hay que sincronizarla y esperar su
aprobación de Meta en cada tenant que use WhatsApp antes de encender el recordatorio.

## 5. El tope por clave lo puede agotar un tercero

La clave pública (`X-CrediFlux-Key`) va dentro de la web del cliente: **cualquiera puede leerla**.
El tope por clave (`DRF_THROTTLE_PUBLIC_API_KEY`, 600/min) suma todo el tráfico del tenant, así que
alguien que reparta peticiones entre muchas IP puede agotarlo y dejar la web del cliente sin
disponibilidad durante ese minuto. Si pasa:

- poner un WAF o reglas de rate limiting en el proxy/CDN delante de `/api/public/v1/`, o
- subir el tope por clave para ese despliegue.

Lo mismo vale para el techo de solicitudes por tenant (`DRF_THROTTLE_PUBLIC_INQUIRY_TENANT`,
1000/día) y el tope de avisos al equipo (`CONSTRUCTORA_LEAD_NOTICES_PER_DAY`, 200/día): limitan el
daño, no lo evitan.

## 6. Frontend y migraciones

- **Migraciones del backend** `constructora` 0011 a 0019 (comprobante de Zelle y reglas de pago, co-comprador,
  borradores y promesa, galería y vencimiento del bloqueo, recordatorio de vencimiento, ficha del vendedor y
  pago en lote, crédito de la tasa, ficha completa del vendedor, su foto y su correo de contacto, y la 0019,
  que pasa ventas y comisiones del usuario al vendedor: cada usuario que figura en una venta queda como
  vendedor) y `users` 0012 y 0013 (permisos del módulo): correr
  `python manage.py migrate_schemas` antes de publicar el frontend nuevo.
- **Build**: el frontend se construye con `VITE_API_URL` y `VITE_APP_URL` (se incrustan al compilar; ver
  `frontend/Dockerfile`). No hay variable propia del módulo.
- **Página pública** `/disponibilidad?key=<clave pública>&project=<código>`: no pide sesión. La clave se genera
  en Configuración → Constructora (si el tenant no tiene una, «Rotar clave»). Abierta desde el dominio propio
  del tenant en CrediFlux no hay que configurar nada más: ese origen siempre puede usar la clave. **Páginas que
  pueden usar la clave** sólo hace falta para otras webs (la del cliente) que llamen a la API pública; desde un
  origen que no esté ahí, el navegador bloquea la petición. Sin clave o con una clave inválida muestra «Enlace
  no válido».
- **Rutas del módulo**: `/constructora/{projects,sales,leads,commissions}` y `/settings/constructora`; cada una
  pide su permiso (el cajero sólo ve proyectos, ventas y registra pagos).
- **Prueba de punta a punta**: `frontend/tests/e2e/constructora.spec.ts` registra un pago de verdad. Correrla sólo
  contra una base con `constructora_demo` cargado, nunca contra producción.
