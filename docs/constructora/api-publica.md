# API pública de disponibilidad (Constructora)

Esta guía es para quien programa la web de la constructora. Con esta API la web puede:

1. listar los proyectos en venta,
2. mostrar las unidades de un proyecto (disponibles o no),
3. enviar una solicitud de información de un visitante.

No necesita usuario ni contraseña: se usa una **clave pública** del tenant.

## 1. Antes de empezar: clave y orígenes

Lo hace un administrador de la constructora en CrediFlux, en la configuración del módulo
Constructora (permiso «Configurar la constructora»):

- **Clave pública.** Pulse «Generar clave» (o «Rotar clave» para cambiarla). Tiene la forma
  `pk_live_` seguida de 32 caracteres. Es pública por diseño: va en el JavaScript de la web.
  Al rotarla, la anterior deja de funcionar al instante; actualice la web enseguida.
- **Orígenes permitidos.** La dirección exacta desde donde se carga la web, con esquema y sin
  ruta: `https://martinsa.com.do`, `https://www.martinsa.com.do`. Cada variante (con y sin `www`,
  otro puerto, `http` o `https`) se registra aparte. Como máximo 20. Sin el origen en la lista, el
  navegador bloquea la respuesta (CORS) aunque la clave sea buena. La propia app de CrediFlux de su
  empresa (su dominio, en `http` o `https`) cuenta como origen permitido sin registrarla; la clave
  se exige igual.
- **Avisos.** Los correos y teléfonos de WhatsApp que reciben cada solicitud nueva. Sin correos,
  el aviso va al correo de la empresa.

## 2. Dirección y cabecera

La API vive en el dominio de la constructora en CrediFlux:

```
https://<su-empresa>.crediflux.com.do/api/public/v1/
```

Toda petición lleva la clave en la cabecera `X-CrediFlux-Key`:

```
X-CrediFlux-Key: pk_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

Las respuestas son JSON y llevan `Cache-Control: no-store`.

## 3. Endpoints

### `GET projects/` — proyectos en venta

```json
[
  {
    "code": "GAB3",
    "name": "Residencial Gabriel III",
    "location": "Santo Domingo Este",
    "currency": "USD",
    "delivery_date": "2029-12-01",
    "photo_url": "https://…/media/s/…/",
    "photos": ["https://…/media/s/…/", "https://…/media/s/…/"],
    "units_total": 48,
    "units_available": 17
  }
]
```

Sólo salen los proyectos en estado «en venta». `photo_url` (la portada) puede ser `null`.

`photos` es la galería del proyecto: una lista de enlaces absolutos, en el orden que la constructora
fijó (vacía si no hay fotos). Son enlaces firmados, igual que `photo_url`: **caducan**, así que no
se guardan; se vuelven a pedir cuando la página se carga. Sólo están las fotos de los proyectos que
esta API ya lista. `photos` también viene en el objeto `project` de `projects/<code>/units/`. La
portada (`photo_url`) es un archivo propio: puede no estar entre las `photos`.

### `GET projects/<code>/units/` — unidades de un proyecto

El código no distingue mayúsculas (`gab3` = `GAB3`). Un proyecto que no existe o no está en
venta da 404.

```json
{
  "project": { "code": "GAB3", "name": "Residencial Gabriel III", "...": "igual que arriba" },
  "units": [
    {
      "id": "6f1c…-…",
      "building": "Edificio 3",
      "floor": 3,
      "number": "302",
      "type": "Tipo A · 2 hab",
      "area_m2": "96.40",
      "bedrooms": 2,
      "bathrooms": "2.0",
      "status": "disponible",
      "price": "133894.00",
      "currency": "USD",
      "thumbnail_url": "https://…/media/s/…/",
      "floor_plan_url": "https://…/media/s/…/"
    }
  ]
}
```

- `status` es `disponible` o `no_disponible` (no se distingue si está reservada o vendida).
- `price` es `null` si la constructora decidió no publicar precios en ese proyecto. Muestre el
  precio con el símbolo de su moneda: `US$ 133,894.00` si `currency` es `USD`, `RD$ …` si es `DOP`.
- `id` es el que se manda como `unit` al enviar una solicitud.

### `POST projects/<code>/inquiries/` — solicitud de información

Cuerpo JSON:

| Campo     | Obligatorio | Reglas |
|-----------|-------------|--------|
| `name`    | sí          | hasta 150 caracteres |
| `phone`   | `phone` o `email` | dígitos, `+`, espacios, guiones y paréntesis; al menos 7 dígitos |
| `email`   | `phone` o `email` | correo válido |
| `unit`    | no          | `id` de una unidad **de ese proyecto** (si no, 400) |
| `message` | no          | hasta 1000 caracteres |
| `website` | —           | campo trampa: debe ir **vacío y oculto** (ver abajo) |

Respuesta, siempre la misma si se aceptó:

```
201 Created
{"detail": "Solicitud recibida."}
```

- Se puede pedir información de una unidad que ya no está disponible; la solicitud se registra igual.
- Si la misma persona (mismo teléfono o correo) envía otra vez lo mismo (mismo proyecto y misma
  unidad) en menos de 10 minutos, se responde 201 pero no se registra dos veces ni se avisa otra vez.
- La respuesta nunca devuelve datos de la solicitud.

**Campo trampa `website`.** Ponga en el formulario un campo `website` que el visitante no vea
(oculto con CSS, fuera de la pantalla, `tabindex="-1"` y `autocomplete="off"`) y mándelo siempre.
Las personas lo dejan vacío; los robots que llenan todo lo llenan. Si llega con algo, se responde
201 y la solicitud se descarta en silencio. No use `type="hidden"` ni `display:none` en el propio
input: algunos robots los saltan.

## 4. Errores

| Código | Cuándo | Qué hacer |
|--------|--------|-----------|
| 400 | Datos de la solicitud inválidos | El cuerpo dice qué campo falla (`{"phone": ["…"]}`) |
| 401 | Falta la clave, es incorrecta o se rotó | `{"detail": "Clave pública inválida."}` — revise la clave |
| 404 | Proyecto inexistente o no está en venta, o el módulo no está activo | — |
| 405 | Método no permitido (p. ej. `POST projects/`) | — |
| 415 | La solicitud no se mandó como JSON | Envíe `Content-Type: application/json` |
| 429 | Se pasó un límite | Espere los segundos de la cabecera `Retry-After` |

## 5. Límites

- **600 peticiones por minuto por clave**, sumando todos los visitantes de la web.
- **60 peticiones por minuto por IP** (también cuentan las que fallan por clave mala).
- **5 solicitudes por hora por IP** en `inquiries/`.
- **1000 solicitudes por día por constructora** en `inquiries/`, sumando todas las IP. Pasado ese
  techo se responde 429 hasta el día siguiente.
- **200 avisos al equipo por día.** Las solicitudes que lleguen después se registran igual (el
  visitante recibe el mismo 201), pero el equipo no recibe un aviso por cada una: le llega un solo
  correo diciendo que se alcanzó el tope y que revise la lista de prospectos.

Para no gastar el límite, pida la lista de unidades al cargar la página o al abrir el proyecto, no
en un ciclo.

## 6. Las URL de imágenes caducan

`photo_url`, `thumbnail_url` y `floor_plan_url` son enlaces firmados que **dejan de funcionar al
cabo de una hora**. No los guarde en su base de datos ni en caché de larga duración, y no los copie
a otra página: vuelva a pedir la lista y use los enlaces que vengan en esa respuesta.

## 7. Ejemplo completo (HTML + `fetch`)

Cambie `API` por el dominio de su empresa y `KEY` por su clave. El origen donde se sirva esta
página debe estar en la lista de orígenes permitidos.

```html
<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>Disponibilidad</title>
  <style>
    .trampa { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
    .no_disponible { opacity: .5; }
  </style>
</head>
<body>
  <h1 id="titulo">Cargando…</h1>
  <table>
    <thead><tr><th>Edificio</th><th>Piso</th><th>Unidad</th><th>Tipo</th><th>m²</th><th>Precio</th><th>Estado</th><th></th></tr></thead>
    <tbody id="unidades"></tbody>
  </table>

  <h2>Pida información</h2>
  <form id="solicitud">
    <input type="hidden" name="unit" id="unidad">
    <p id="unidad-elegida">Sin unidad elegida</p>
    <label>Nombre <input name="name" required maxlength="150"></label>
    <label>Teléfono <input name="phone" type="tel" maxlength="30"></label>
    <label>Correo <input name="email" type="email"></label>
    <label>Mensaje <textarea name="message" maxlength="1000"></textarea></label>
    <!-- Campo trampa: debe quedar vacío. -->
    <div class="trampa" aria-hidden="true">
      <label>No llene este campo <input name="website" tabindex="-1" autocomplete="off"></label>
    </div>
    <button type="submit">Enviar</button>
    <p id="resultado" role="status"></p>
  </form>

  <script>
    const API = 'https://su-empresa.crediflux.com.do/api/public/v1';
    const KEY = 'pk_live_REEMPLACE_POR_SU_CLAVE';
    const PROYECTO = 'GAB3';
    const SIMBOLO = { USD: 'US$', DOP: 'RD$' };

    async function api(path, options = {}) {
      const r = await fetch(`${API}${path}`, {
        ...options,
        headers: { 'X-CrediFlux-Key': KEY, 'Content-Type': 'application/json', ...(options.headers || {}) },
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(data.detail || `Error ${r.status}`), { status: r.status, data });
      return data;
    }

    function precio(u) {
      if (u.price === null) return 'Consultar';
      const monto = Number(u.price).toLocaleString('en-US', { minimumFractionDigits: 2 });
      return `${SIMBOLO[u.currency] || u.currency} ${monto}`;
    }

    function celda(texto) {
      const td = document.createElement('td');
      td.textContent = texto;  // textContent: nunca insertar HTML recibido
      return td;
    }

    async function cargar() {
      // Se pide cada vez: las URL de imágenes caducan en una hora.
      const { project, units } = await api(`/projects/${PROYECTO}/units/`);
      document.getElementById('titulo').textContent = project.name;
      const tbody = document.getElementById('unidades');
      tbody.replaceChildren();
      for (const u of units) {
        const tr = document.createElement('tr');
        tr.className = u.status;
        tr.append(
          celda(u.building), celda(u.floor), celda(u.number), celda(u.type), celda(u.area_m2),
          celda(precio(u)), celda(u.status === 'disponible' ? 'Disponible' : 'No disponible'),
        );
        const accion = document.createElement('td');
        const boton = document.createElement('button');
        boton.textContent = 'Me interesa';
        boton.onclick = () => {
          document.getElementById('unidad').value = u.id;
          document.getElementById('unidad-elegida').textContent = `Unidad ${u.building} · ${u.number}`;
        };
        accion.append(boton);
        tr.append(accion);
        tbody.append(tr);
      }
    }

    document.getElementById('solicitud').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const cuerpo = {
        name: f.get('name'),
        phone: f.get('phone'),
        email: f.get('email'),
        message: f.get('message'),
        website: f.get('website'),  // siempre se manda; vacío si lo llenó una persona
      };
      if (f.get('unit')) cuerpo.unit = f.get('unit');
      const resultado = document.getElementById('resultado');
      try {
        await api(`/projects/${PROYECTO}/inquiries/`, { method: 'POST', body: JSON.stringify(cuerpo) });
        resultado.textContent = 'Gracias. Le contactaremos pronto.';
        e.target.reset();
      } catch (err) {
        if (err.status === 429) resultado.textContent = 'Demasiados envíos. Intente más tarde.';
        else if (err.status === 400) resultado.textContent = 'Revise los datos: falta un teléfono o un correo válido.';
        else resultado.textContent = 'No se pudo enviar. Intente más tarde.';
      }
    });

    cargar().catch(() => {
      document.getElementById('titulo').textContent = 'No se pudo cargar la disponibilidad.';
    });
  </script>
</body>
</html>
```

## 8. Página lista para usar

Si no quiere programar nada, CrediFlux ya trae una página pública de disponibilidad. Está en el
dominio de la constructora en CrediFlux y se abre con la clave en el enlace:

```
https://<su-empresa>.crediflux.com.do/disponibilidad?key=pk_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
https://<su-empresa>.crediflux.com.do/disponibilidad?key=pk_live_…&project=GAB3
```

- `key` (obligatoria): la clave pública de la sección 1 (`pk_live_` y 32 caracteres). Sin ella, con una
  clave mal formada o rotada, la página dice «Enlace no válido». La página no se indexa en buscadores.
- `project` (opcional): el código del proyecto (`GAB3`; no distingue mayúsculas). Sin él se abre el
  primer proyecto en venta, y si hay varios se puede cambiar de proyecto en la propia página.

El administrador copia el enlace con «Copiar link de disponibilidad» (en Proyectos, con el código del
proyecto ya puesto, y en Configuración › Constructora).

**Qué muestra.** El nombre de la empresa como texto en la cabecera (sin logo; si no se puede leer, sólo el nombre del proyecto), los proyectos en venta, la galería de fotos del proyecto
(sin avance automático; se mueve con botones o con las flechas del teclado), el mapa de unidades con
sólo dos estados (**Disponible** y **No disponible**), el plano y el precio de la unidad elegida
(el precio sólo si el proyecto publica precios, con `US$` o `RD$` según su moneda) y el formulario
«Pida información» (nombre, teléfono, correo y mensaje; con el campo trampa ya incluido). Una unidad
no disponible no se puede elegir. Es la misma información y los mismos límites de la API de las
secciones anteriores, y la página se ve igual con o sin sesión abierta en CrediFlux: nunca usa la sesión.

**Orígenes permitidos.** La página se sirve desde el propio dominio de su empresa en CrediFlux, que
cuenta como origen permitido sin registrarlo (sección 1), así que **no tiene que añadir nada** a la
lista de orígenes para usarla. La clave se exige igual.

**Cómo ponerla en su web.**

- **Enlazarla** desde su sitio (botón «Ver disponibilidad» con el enlace de arriba): funciona sin
  más.
- **Incrustarla** con `<iframe src="…/disponibilidad?key=…">`: la propia aplicación de CrediFlux no
  envía `X-Frame-Options` ni `Content-Security-Policy: frame-ancestors` al servir esta página (sólo
  la API de Django, en producción, lleva `X-Frame-Options: DENY`, y eso no afecta a la página). El
  servidor que haya delante de la aplicación en su instalación (proxy, CDN) sí podría añadirlos:
  pruebe el `iframe` en su web antes de publicarlo, y si el navegador lo bloquea, use el enlace o la
  API de las secciones anteriores.
- **Hacer su propia página** con la API (sección 7): es lo que conviene si necesita su propio diseño.

La clave va en el enlace y es pública, pero no la ponga donde no haga falta; si la rota, actualice
todos los enlaces y los `iframe`. La aplicación envía `Referrer-Policy: no-referrer`, así que la clave
no sale en la cabecera `Referer` hacia otros sitios.
