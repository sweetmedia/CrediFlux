# Producción en el VPS (beta)

Runbook para subir CrediFlux V2 al VPS actual (`23.95.73.125`) con `docker-compose.prod.yml`. El VPS
es compartido: allí también corren kinpop y la web/landing de CrediFlux. La migración a Sevalla
está al final.

**Topología**

```
Cliente → Cloudflare (proxy, TLS)
        → nginx del host (cert de origen *.crediflux.com.do; docs/deployment/nginx/crediflux-prod.conf)
        → 127.0.0.1:3700  frontend (SPA, nginx del contenedor)
        → 127.0.0.1:8700  backend (gunicorn)    + celery + celery-beat
          (db y redis sin puertos publicados)
```

- **Repo:** `/opt/crediflux-prod`, rama `v2` de github. `/opt/crediflux` (V1) queda intacto como
  rollback.
- **Datos:**
  - Postgres en el volumen `crediflux-prod_pg_data`;
  - archivos subidos en `/opt/crediflux-prod/data/media`;
  - estáticos de Django en `/opt/crediflux-prod/data/static`, que sirve nginx.
- El stack V1 anterior (`crediflux_*`, puertos 3600/8600 y volumen `crediflux_postgres_data`) está
  parado. No se borra hasta que el beta esté estable.

## 0. Antes (una vez, fuera del servidor)

- **Cloudflare:**
  - SSL/TLS en **Full (strict)**: el origen ya tiene el certificado de origen de Cloudflare en
    `/etc/nginx/ssl/crediflux-origin.*`.
  - DNS proxied (nube naranja) para `app` y `*` en `crediflux.com.do`.
- **Resend:**
  - Verificar el dominio `crediflux.com.do` (registros SPF/DKIM en Cloudflare).
  - Crear una API key de envío.
  - El remitente es `DEFAULT_FROM_EMAIL`.
- **Disco:** el `/` del VPS está al 82 % (13 GB libres). Limpiar imágenes viejas antes de construir:
  `docker image prune -a` revisando qué borra. No borrar los volúmenes de kinpop ni los de la web.

## 1. Código y variables

```bash
git clone -b v2 https://github.com/sweetmedia/CrediFlux.git /opt/crediflux-prod
cd /opt/crediflux-prod
cp .env.production.example .env.production && chmod 600 .env.production
mkdir -p data/media data/static
```

Rellenar `.env.production`:
- los cuatro `CAMBIAR` (los comandos para generarlos están en el archivo);
- revisar dominios y correo.

`FIELD_ENCRYPTION_KEY` y `POSTGRES_PASSWORD` se guardan también en el gestor de contraseñas. Sin
`FIELD_ENCRYPTION_KEY` no se descifran los secretos guardados en la BD.

`VITE_APP_URL` tiene que tener el mismo host que `FRONTEND_URL`, porque se incrusta en el build.

`VITE_TENANT_BASE_DOMAIN` (igual que `TENANT_BASE_DOMAIN`, p. ej. `crediflux.com.do`) también se incrusta en el build: con ella `/select-tenant` lleva a `https://<financiera>.crediflux.com.do/login`. Es obligatoria en `docker-compose.prod.yml`; un `.env.production` de antes de F3 hay que completarlo antes de reconstruir el frontend.

## 2. Construir e inicializar

```bash
C="docker compose -f docker-compose.prod.yml --env-file .env.production"
$C build
$C up -d db redis
$C run --rm backend python manage.py migrate_schemas --shared
$C run --rm backend python manage.py init_public_tenant --domain app.crediflux.com.do
$C run --rm backend python manage.py createsuperuser   # superusuario de plataforma (sin tenant)
$C run --rm backend python manage.py setup_periodic_tasks
$C up -d
$C ps    # backend healthy
```

Las migraciones nunca corren solas. En cada actualización:
`$C run --rm backend python manage.py migrate_schemas` (todos los schemas).

## 3. nginx del host

```bash
cp docs/deployment/nginx/crediflux-prod.conf /etc/nginx/sites-available/
ln -s /etc/nginx/sites-available/crediflux-prod.conf /etc/nginx/sites-enabled/
rm /etc/nginx/sites-enabled/crediflux-ssl.conf     # vhost V1 (3000/8000)
```

En `/etc/nginx/sites-enabled/crediflux.com.do`:
- quitar los bloques de puerto 80 de `app.`, `demo.` y el comodín `~^(?<tenant>…)`, que apuntan a
  3600/8600;
- dejar el de `crediflux.com.do` / `www`, la landing.

Después:

```bash
nginx -t && systemctl reload nginx
```

Antes de recargar, revisar que los rangos `set_real_ip_from` del conf coinciden con
https://www.cloudflare.com/ips/.

## 4. Firewall

Docker publica en `127.0.0.1`, así que nada del stack queda expuesto. Aun así, cerrar las reglas
V1 que ya no se usan:

```bash
ufw delete allow 8600/tcp
ufw delete allow 3600/tcp
ufw delete allow 8625/tcp
```

## 5. Alta del cliente beta

- Desde `https://app.crediflux.com.do/register`, o desde el admin con el superusuario de plataforma
  en `https://app.crediflux.com.do/admin/`.
- El tenant queda en `https://<subdominio>.crediflux.com.do`.
- Revisar su política de préstamos en Configuración. Los defaults de tenants nuevos son estrictos:
  cédula y aprobación de desembolso obligatorias, tasa máxima del 36 % anual.

## 5b. Padrón de la JCE (D5)

El padrón vive en `public.padron_jce` y se carga con un comando, todo o nada: si el archivo trae
una línea con otro número de columnas, una cédula que no sea de 11 dígitos o un sexo distinto de
M/F, no se carga nada y la tabla anterior queda intacta. Archivo `|`-delimitado, UTF-8, sin cabecera.

```bash
cd /opt/crediflux-prod
C="docker compose -f docker-compose.prod.yml --env-file .env.production"
$C cp /opt/crediflux/data/padron_extract.csv backend:/tmp/padron_extract.csv
# 1) validar sin tocar la tabla
$C exec backend python manage.py load_padron_jce /tmp/padron_extract.csv --dry-run
# 2) cargar (reemplaza el contenido anterior; ~7,9 M de filas)
$C exec backend python manage.py load_padron_jce /tmp/padron_extract.csv
$C exec backend rm /tmp/padron_extract.csv
```

La carga bloquea la tabla del padrón mientras dura (las consultas por cédula esperan), así que hay
que correrla en una ventana tranquila. `--dry-run` hace la carga completa y la revierte, por lo que
tarda casi lo mismo. Si el archivo trae menos del 90 % de las filas actuales el comando se niega
(parece truncado); `--force` sólo para un archivo intencionalmente más pequeño.

Es un dato de referencia pesado (550 MB): no va en el repo ni en los backups de media.

No cargarlo hasta que el despliegue tenga los topes diarios de consulta (ver 7b, punto 3).

## 6. Comprobaciones después de subir

Sin carga y sin datos reales:

- [ ] `curl -sI https://app.crediflux.com.do/api/health/` → 200 por Cloudflare.
- [ ] `https://app.crediflux.com.do/swagger/` → 404 (la documentación no se publica).
- [ ] Login en el subdominio del beta y en `/admin/`.
- [ ] Correo de reset recibido, con remitente correcto y enlace al subdominio del tenant.
- [ ] IP real:
  - hacer una acción y ver en la auditoría (`/api/audit/` o el admin) que `ip_address` es la IP
    pública propia;
  - repetir con un `X-Forwarded-For: 192.0.2.1` inventado: debe seguir saliendo la real. Cierra la
    pista `DRF_NUM_PROXIES` de run-7.
- [ ] `docker compose … exec backend python -c "from django.conf import settings as s; print(s.DEBUG, getattr(s,'CORS_ALLOW_ALL_ORIGINS',False))"`
      → `False False`. Cierra la pista del overlay de run-7.
- [ ] Subir un documento de prueba y abrirlo: la URL es `/media/s/<firma>/`, y `/media/<ruta>` da 404.

## 7. Backups y tareas

En el `crontab` de root:

```cron
# BD + media cada noche, 7 días de retención (copiar fuera del VPS: el disco es pequeño)
30 3 * * * cd /opt/crediflux-prod && docker compose -f docker-compose.prod.yml --env-file .env.production exec -T db pg_dump -U crediflux -Fc crediflux > /opt/backups/crediflux-$(date +\%F).dump && tar czf /opt/backups/crediflux-media-$(date +\%F).tgz -C data media && find /opt/backups -name 'crediflux-*' -mtime +7 -delete
# Registros pendientes sin aprovisionar: se borran a los 7 días
15 4 * * * cd /opt/crediflux-prod && docker compose -f docker-compose.prod.yml --env-file .env.production exec -T backend python manage.py expire_pending_registrations --days 7
```

Probar una restauración en local antes de dar el beta por estable:
`pg_restore -d <bd vacía> crediflux-AAAA-MM-DD.dump`.

## 7b. Antes de desplegar F2 (roles editables, padrón, reverso con TOTP, 2FA obligatoria)

F2 trae migraciones que tocan todos los schemas y reglas nuevas de acceso. Antes del `git pull`
de la sección 8:

1. **Probar las migraciones contra una copia de producción.** Son `users` 0009–0011 (modelo
   `Role`, roles de sistema de cada financiera existente, `role` sin `choices`), `loans` 0023–0024
   (apodo y supervisor del cliente, dígitos de la cédula del garante), `core` 0001 (tabla
   `public.padron_jce`, sólo en public) y `audit` 0003–0004 (acciones `cedula_lookup` y
   `payment_void_auth_failed`).

   ```bash
   cd /opt/crediflux-prod
   C="docker compose -f docker-compose.prod.yml --env-file .env.production"
   # copia de la BD de producción en una BD aparte del mismo Postgres
   $C exec -T db pg_dump -U crediflux -Fc crediflux > /opt/backups/pre-f2.dump
   $C exec -T db createdb -U crediflux crediflux_f2_ensayo
   $C exec -T db pg_restore -U crediflux -d crediflux_f2_ensayo < /opt/backups/pre-f2.dump
   # con el código de F2 ya construido (git fetch + checkout del commit + $C build backend):
   $C run --rm -e DATABASE_URL=postgres://crediflux:<POSTGRES_PASSWORD>@db:5432/crediflux_f2_ensayo \
       backend python manage.py migrate_schemas
   $C exec -T db dropdb -U crediflux crediflux_f2_ensayo
   ```

   Sólo si termina sin errores en todos los schemas se sigue con la sección 8. Guardar
   `pre-f2.dump` hasta que F2 esté estable (es el rollback).

2. **2FA del dueño y los administradores.** Desde F2 la API niega todo, salvo la configuración de
   la 2FA, al dueño y a los usuarios con rol `admin` que no la tengan activa: la app los manda a
   `/setup-2fa` en el primer ingreso. Avisar al cliente beta antes de desplegar. La cuenta demo
   también la necesita: si se comparte en demos, hay que compartir también el TOTP (o un código de
   respaldo), o crear para las demos un usuario con un rol que no sea admin.

3. **Padrón (5b) sólo después de los topes diarios.** No cargar el padrón en un despliegue que no
   tenga los topes diarios de consulta (run-8 M1): `DRF_THROTTLE_CEDULA_LOOKUP_DAY` (por usuario,
   300/día por defecto) y `DRF_THROTTLE_CEDULA_LOOKUP_TENANT_DAY` (por financiera, 2000/día),
   además del `DRF_THROTTLE_CEDULA_LOOKUP` por minuto. Comprobar que están activos antes de cargar:

   ```bash
   $C exec backend python -c "from django.conf import settings as s; r=s.REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']; print(r['cedula_lookup'], r['cedula_lookup_day'], r['cedula_lookup_tenant_day'])"
   ```

## 7c. Despliegue de F3a (clientes y préstamos): contratos y demo nuevo

> **Requiere el visto bueno de Juan.** No desplegar F3a ni re-sembrar el demo sin su OK
> explícito: el paso 4 **borra todos los clientes, préstamos y pagos del tenant demo**.

F3a trae «sin contrato no hay préstamo» (todo préstamo nace con su contrato y cada financiera
necesita los modelos de contrato de CrediFlux), la política en % mensual sin topes y una siembra
del demo que pasa por los servicios reales (los pagos cuadran con las cuotas y los saldos).

```bash
cd /opt/crediflux-prod
C="docker compose -f docker-compose.prod.yml --env-file .env.production"
```

1. **Backup** antes de nada (es el rollback). Si un paso falla, se detiene; no seguir sin un dump
   que no esté vacío:

   ```bash
   set -o pipefail
   mkdir -p /opt/backups
   F=$(date +%F)
   $C exec -T db pg_dump -U crediflux -Fc crediflux > /opt/backups/pre-f3a-$F.dump \
     && tar czf /opt/backups/pre-f3a-media-$F.tgz -C data media \
     && test -s /opt/backups/pre-f3a-$F.dump && test -s /opt/backups/pre-f3a-media-$F.tgz \
     && ls -lh /opt/backups/pre-f3a-$F.* \
     && $C exec -T db pg_restore --list < /opt/backups/pre-f3a-$F.dump | head -5
   ```

   El dump de la beta pesa varios cientos de MB (el padrón de la JCE va dentro); uno de pocos KB
   es un fallo.

2. **Código y migraciones** (sección 8): `git pull --ff-only`, `$C build`, luego, con una foto de
   la política de cada financiera antes y después (la migración `tenants.0022` pasa las tasas de
   anuales a % mensual y los topes por defecto a «sin tope»):

   ```bash
   POLITICA="SELECT schema_name, default_interest_rate, min_interest_rate, max_interest_rate,
     max_loan_amount FROM tenants ORDER BY schema_name;"
   $C exec -T db psql -U crediflux crediflux -c "$POLITICA" | tee /opt/backups/politica-antes-$F.txt
   $C run --rm backend python manage.py migrate_schemas
   $C exec -T db psql -U crediflux crediflux -c "$POLITICA" | tee /opt/backups/politica-despues-$F.txt
   ```

   Revisa la foto de después fila por fila: la tasa predeterminada debe quedar dentro de
   [mínima, máxima] (vacío = sin límite) y en valores mensuales (p. ej. 5.00, no 15.00 ni 60.00).
   Si una financiera tenía una predeterminada anual sin topes, la migración no puede saberlo:
   corrígela a mano en Configuración › Préstamos.

   **La 0022 no es reversible** una vez que hay topes en NULL («sin tope»): `migrate tenants 0021`
   no reconstruye los valores anuales. Volver atrás es **restaurar el dump** del paso 1.

3. **Modelos de contrato en todas las financieras** (idempotente: no pisa plantillas editadas, y
   el modelo genérico sólo queda «por defecto» en las financieras que no tienen ya una plantilla
   activa por defecto; las que eligieron la suya la conservan):

   ```bash
   $C run --rm backend python manage.py seed_contract_templates --all
   ```

   Sin esto, crear un préstamo en una financiera existente falla con «No hay una plantilla de
   contrato activa para este tipo».

4. **Re-sembrar el demo — sólo con el OK de Juan** (borra los datos del demo y los vuelve a
   crear; todo o nada, en una transacción):

   ```bash
   $C up -d
   $C exec backend python manage.py tenant_command seed_demo_data --schema=demo --reset
   ```

   El comando pide escribir `demo` para confirmar: ese es el paso del visto bueno de Juan (no usar
   `--no-input`). `--reset` se niega en cualquier tenant que no sea `demo`.

   Opera como el dueño del tenant (o `--usuario <email>` de un admin). Si el dueño no tiene 2FA y
   el tenant la exige, la API lo rechaza: el demo tiene `require_2fa` apagado. Si algo depende de
   los datos (p. ej. facturas emitidas a clientes del demo) el comando se niega sin borrar nada.

5. **Humo en `https://demo.crediflux.com.do`:**
   - [ ] Préstamos: hay activos al día, uno en mora, uno saldado, uno «Por aprobar» y uno en la
         pestaña «Por desembolsar».
   - [ ] En un préstamo activo, «Pagado» es la suma de la pestaña Pagos y las cuotas pagadas
         coinciden con esos pagos; el saldado tiene balance RD$ 0.00.
   - [ ] Cliente nuevo (sin datos laborales) → préstamo RD$ 50,000 al 5 % mensual, 12 cuotas,
         francés → el aviso dice «contrato … pendiente de firma» → aprobar → firmar como cliente
         desde el contrato → desembolsar → la cuota es **RD$ 5,641.27** y el contrato «Vigente».
         Es el mismo recorrido de `frontend/tests/e2e/flujo-cliente-prestamo.spec.ts`, que también
         se puede correr contra el demo con `PLAYWRIGHT_BASE_URL`, `E2E_EMAIL` y `E2E_PASSWORD`
         (la política del demo no debe exigir documento de identidad: el recorrido no lo carga).
   - [ ] Borrar a mano ese cliente de prueba no es posible si tiene préstamo desembolsado: déjalo
         o vuelve a correr el paso 4 (con OK de Juan).

**Rollback:** como en la sección 8, restaurando `pre-f3a-<fecha>.dump` y el tgz de media. No hay
rollback por migraciones: la `tenants.0022` no se puede deshacer sin perder la política (ver paso 2).

## 7d. Despliegue de F3b (pagos con reparto por cuota)

F3b guarda cuánto de cada pago fue a cada cuota (mora, interés y capital) y reconstruye el estado
de las cuotas **sólo** con esos repartos. Los pagos registrados antes de F3b no los tienen: sin el
respaldo dejarían de contar para las cuotas y los saldos se verían como si nunca se hubieran
pagado.

> **La app vieja no puede quedar sirviendo entre `migrate_schemas` y el respaldo.** La migración
> añade a las cuotas columnas NOT NULL sin valor por defecto en la base (el código viejo ya no
> puede crear cuotas: falla al desembolsar), un pago guardado por el código viejo después del respaldo queda sin reparto, y uno del
> código nuevo antes del respaldo se repartiría sobre cuotas que aún no cuentan los pagos viejos.
> Por eso se detienen `backend`, `celery` y `celery-beat` **antes** de migrar y sólo se levantan
> después del respaldo. Mientras tanto el sitio está **en mantenimiento**: la página carga pero la
> API no responde (nadie puede entrar ni registrar pagos); avisa a las financieras de la ventana.
> El respaldo es idempotente: sólo toca pagos completados sin reparto, así que repetirlo es seguro.

```bash
cd /opt/crediflux-prod
C="docker compose -f docker-compose.prod.yml --env-file .env.production"
```

1. **Backup** como en el paso 1 de la 7c (con prefijo `pre-f3b-`); es el rollback.

2. **Código y build** (sección 8), sin tocar todavía lo que está corriendo:

   ```bash
   git pull --ff-only
   $C build
   ```

3. **Detener la app (empieza el mantenimiento)** antes de migrar:

   ```bash
   $C stop backend celery celery-beat
   $C ps
   ```

   `backend`, `celery` y `celery-beat` deben salir detenidos (`exited`); `db` y `redis` siguen
   arriba.

4. **Migraciones:**

   ```bash
   $C run --rm backend python manage.py migrate_schemas
   ```

   `loans/0035` imprime por schema «préstamos con mínimo al saldar: N de M»: cada préstamo
   existente toma el mínimo de cuotas al saldar que dice el texto de su contrato (cláusula SEXTO
   del pagaré; el firmado si hay uno). Los del contrato genérico, sin esa cláusula, quedan en 0 y
   al saldar sólo pagan el capital de las cuotas restantes. Un N distinto de lo esperado (p. ej.
   préstamos firmados con el pagaré que no aparecen) se revisa antes de levantar la app.

   > **Si `feat/constructora` ya se unió a esta rama:** `users/0012_late_fees_waive.py` y
   > `users/0012_permisos_constructora.py` (más su `0013_…`) comparten número y quedan como dos
   > nodos hoja en `users`, y `migrate_schemas` falla con «Conflicting migrations». Antes de
   > desplegar, en el entorno de desarrollo, ejecuta
   > `python manage.py makemigrations users --merge`, confirma la migración de fusión resultante y
   > súbela con el resto del código.

5. **Ensayo del respaldo** (no escribe nada). Revisa el resumen
   «N pagos, M préstamos, K con diferencia, S sin cuotas abiertas»:
   - K cuenta los pagos cuyo capital cambia al repartirse con la política de la financiera y los
     que superaban lo que se debía a su fecha (se reparten hasta saldar).
   - S cuenta los pagos que a su fecha ya no encontraban cuotas abiertas (préstamo ya saldado):
     no se tocan, conservan sus montos y quedan sin reparto; revísalos a mano.
   - Los préstamos sin cronograma (o con todas sus cuotas castigadas) no se cuentan ni se tocan.

   ```bash
   $C run --rm backend python manage.py backfill_payment_allocations --dry-run
   ```

   Se puede limitar a una financiera con `--schema=<schema>`. Si el resumen no cuadra con lo
   esperado, no sigas: restaura el dump del paso 1 y vuelve a levantar la versión anterior.

6. **Respaldo real** (mismo comando, sin `--dry-run`):

   ```bash
   $C run --rm backend python manage.py backfill_payment_allocations
   ```

   Repetirlo debe dar «0 pagos, 0 préstamos, 0 con diferencia» (S se repite: esos pagos siguen
   sin reparto).

7. **Levantar la app (termina el mantenimiento):**

   ```bash
   $C up -d
   ```

8. **Comprobación de seguridad** justo después de levantar: el respaldo otra vez debe dar
   «0 pagos, 0 préstamos, 0 con diferencia». Otra cosa significa que entró un pago sin reparto
   (algo quedó corriendo con el código viejo): ese mismo comando ya lo repartió; averigua qué
   proceso lo registró.

   ```bash
   $C exec backend python manage.py backfill_payment_allocations
   ```

**Rollback:** restaurar `pre-f3b-<fecha>.dump` (sección 8); el respaldo no se deshace por separado.

## 8. Actualizar

**Antes, en la Mac: publicar la versión.** Desde la rama que se va a desplegar, con el árbol limpio:

```bash
scripts/release/publicar.sh        # node 24; sólo revisar: node scripts/release/release.mjs --revisar
git push github HEAD:v2 vX.Y.Z     # la versión que imprimió
```

`publicar.sh` junta las entradas de `changelog.d/` en `CHANGELOG.md` y en la pantalla
`/novedades`, calcula la versión (MINOR si hay algo nuevo, PATCH si sólo corrige), las borra, hace
el commit `release: vX.Y.Z (…)` y el tag. Se niega si hay otros cambios sin commitear o si el tag ya
existe; si sólo hay entradas internas, no crea versión y se despliega igual. Ver
[`changelog.d/README.md`](../../changelog.d/README.md).

Después, en el VPS:

```bash
cd /opt/crediflux-prod && git pull --ff-only
$C build && $C run --rm backend python manage.py migrate_schemas && $C up -d
```

**Rollback:**
1. `git checkout <commit anterior>` y luego `$C build && $C up -d`.
2. Si hubo migraciones, restaurar el dump de esa noche.

## 9. Migrar a Sevalla (después del beta)

Las imágenes y las variables son las mismas; cambia la infraestructura:

1. **Postgres gestionado** en Sevalla:
   - `DATABASE_URL` sustituye a `POSTGRES_*`;
   - restaurar el último `pg_dump -Fc` con `pg_restore`;
   - django-tenants necesita que el usuario pueda crear schemas.
2. **Redis gestionado**: `REDIS_URL`, `CELERY_BROKER_URL` y `CELERY_RESULT_BACKEND`.
3. **Procesos:**
   - `backend` (web, puerto 8000);
   - `celery` y `celery-beat` (workers con el mismo Dockerfile y otro comando);
   - `frontend` como sitio estático (build de `frontend/`, fallback a `index.html`, y la cabecera
     `Referrer-Policy: no-referrer` de `frontend/nginx.conf`).
4. **Media:**
   - Sevalla no tiene disco persistente compartido: pasar a object storage.
   - Antes hay que separar media de static: storage propio para media con `location='media'`,
     privado y con URLs firmadas. Es la pista S3 de run-7.
   - Hasta entonces no activar `USE_S3`.
5. **Proxy:**
   - Cloudflare delante de Sevalla cambia la cadena de proxies. Recalcular `DRF_NUM_PROXIES` o
     confiar sólo en `CF-Connecting-IP`, y repetir la comprobación de IP real del §6.
6. **Dominios:** wildcard `*.crediflux.com.do` hacia Sevalla; comprobar que la plataforma admite
   dominios comodín con TLS.
