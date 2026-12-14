// Las entradas de changelog SIN número de versión, copiadas de NexFacturas y adaptadas a CrediFlux.
//
// Cada rama que llega a producción deja `changelog.d/<slug>.md` (el slug es el nombre de la rama o
// de la funcionalidad: `f4b-configuracion`). En el despliegue, `release.mjs` (que corre
// `publicar.sh` a mano) calcula la versión con este módulo, escribe `CHANGELOG.md` y
// `frontend/lib/novedades.ts` y borra las entradas. Así ninguna rama escribe un número que otra
// pueda ocupar antes.
//
// Diferencias con NexFacturas: no hay PRs (las ramas se unen en local) ni enlaces (el repo es
// privado, quien usa CrediFlux no podría abrirlos), y CrediFlux es un solo producto (sin
// `productos:`). La clave que une el CHANGELOG con novedades.ts es el `id` de la entrada, que va en
// cada viñeta pública del CHANGELOG como comentario HTML invisible: `<!-- f4b-configuracion -->`.
//
// Sin dependencias a propósito: lo usan `release.mjs` (node a secas) y las pruebas del frontend
// (vitest), y los dos tienen que leer las entradas exactamente igual.

/** Tipos de entrada. `interno` no se le cuenta al usuario: sólo va plegado en el CHANGELOG. */
export const TIPOS = ["nuevo", "mejora", "corregido", "interno"];
const CLAVES = ["id", "tipo", "area", "mayor"];
const SECCIONES = ["changelog", "novedad", "interno"];

/** El id de una entrada: minúsculas, números y guiones (`f4b-configuracion`). */
export const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Encabezado del CHANGELOG para cada tipo visible, en el orden en que se escriben. */
const SECCION = { nuevo: "Nuevo", mejora: "Mejorado", corregido: "Corregido" };

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** La marca que une una viñeta pública del CHANGELOG con su entrada de novedades.ts. */
export const marca = (id) => `<!-- ${id} -->`;
/** Todas las marcas de un texto, en orden. */
export const MARCA = /<!-- ([a-z0-9]+(?:-[a-z0-9]+)*) -->/g;

/**
 * Lee una entrada. Devuelve `{ fragmento, errores }`: `errores` vacío = bien escrita.
 * El nombre del archivo (sin `.md`) tiene que ser su `id`.
 */
export function leerFragmento(texto, nombre) {
  const errores = [];
  texto = texto.replace(/\r\n/g, "\n");
  const m = texto.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n([\s\S]*)$/);
  if (!m) return { fragmento: null, errores: [`${nombre}: falta la cabecera --- … --- al principio`] };
  const meta = {};
  for (const linea of m[1].split("\n")) {
    if (!linea.trim() || linea.trim().startsWith("#")) continue;
    // Un comentario va tras DOS espacios o más («tipo: nuevo  # …»): así «area: Cuota #2» se lee entero.
    const kv = linea.match(/^(\w+):\s*(.*?)\s*(?:\s{2,}#.*)?$/);
    if (!kv) { errores.push(`${nombre}: no entiendo la línea «${linea}» de la cabecera`); continue; }
    if (!CLAVES.includes(kv[1])) { errores.push(`${nombre}: «${kv[1]}:» no es una clave de la cabecera (son ${CLAVES.join(", ")})`); continue; }
    if (kv[1] in meta) { errores.push(`${nombre}: «${kv[1]}:» está dos veces en la cabecera`); continue; }
    meta[kv[1]] = kv[2];
  }
  // Secciones `## Changelog`, `## Novedad`, `## Interno`.
  const secciones = {};
  let actual = null;
  for (const linea of m[2].split("\n")) {
    const h = linea.match(/^## (.+?)\s*$/);
    if (h) {
      actual = h[1].toLowerCase();
      if (!SECCIONES.includes(actual)) errores.push(`${nombre}: «## ${h[1]}» no es una sección (son ## Changelog, ## Novedad, ## Interno)`);
      else if (secciones[actual]) errores.push(`${nombre}: «## ${h[1]}» está dos veces`);
      secciones[actual] = [];
      continue;
    }
    if (actual) secciones[actual].push(linea);
  }
  const bloque = (k) => (secciones[k] ?? []).join("\n").trim();

  const id = meta.id ?? "";
  const tipo = meta.tipo;
  const fragmento = {
    id, tipo, area: meta.area ?? "",
    mayor: meta.mayor === "true",
    changelog: bloque("changelog"), novedad: bloque("novedad").replace(/\s*\n\s*/g, " "), interno: bloque("interno"),
  };

  if (!id) errores.push(`${nombre}: falta «id:» (el slug de la rama, igual que el nombre del archivo)`);
  else if (!ID.test(id)) errores.push(`${nombre}: «id:» va en minúsculas, números y guiones («f4b-configuracion»)`);
  else if (id !== nombre) errores.push(`${nombre}: el archivo tiene que llamarse ${id}.md (su id)`);
  if (meta.mayor !== undefined && !["true", "false"].includes(meta.mayor)) errores.push(`${nombre}: «mayor:» es true o false`);
  if (tipo === "interno" && fragmento.mayor) errores.push(`${nombre}: una entrada «interno» no puede ser «mayor» (no rompe nada que el usuario use)`);
  if (tipo === "interno" && (fragmento.changelog || fragmento.novedad))
    errores.push(`${nombre}: una entrada «interno» no lleva «## Changelog» ni «## Novedad» (el usuario no la nota); si la nota, no es interna`);
  if (!TIPOS.includes(tipo)) errores.push(`${nombre}: «tipo:» tiene que ser uno de ${TIPOS.join(", ")}`);
  if (tipo !== "interno") {
    if (!fragmento.area) errores.push(`${nombre}: falta «area:» (el módulo como lo ve el usuario: «Préstamos», «Configuración»…)`);
    if (!fragmento.changelog) errores.push(`${nombre}: falta la sección «## Changelog» (lo que el usuario nota)`);
    if (!fragmento.novedad) errores.push(`${nombre}: falta la sección «## Novedad» (el texto de /novedades)`);
    const lineas = fragmento.changelog.split("\n").filter((l) => l.trim());
    if (lineas.some((l) => !l.startsWith("- ")))
      errores.push(`${nombre}: «## Changelog» va en viñetas de una sola línea («- **Área** — …»)`);
    if (lineas.some((l) => l.startsWith("- ") && !l.startsWith("- **"))) errores.push(`${nombre}: cada viñeta de «## Changelog» empieza con «- **Área**»`);
  } else if (!fragmento.interno) {
    errores.push(`${nombre}: una entrada «interno» necesita su sección «## Interno»`);
  }
  // Sin enlaces a PRs ni al repo: es privado y quien usa CrediFlux no podría abrirlos. Los commits
  // se citan como texto (`a265e72`).
  const todo = [fragmento.changelog, fragmento.novedad, fragmento.interno].join("\n");
  if (/github\.com|\[#\d+\]\(/.test(todo)) errores.push(`${nombre}: sin enlaces a GitHub ni a PRs (el repo es privado); cita los commits como texto`);
  // La marca `<!-- id -->` la pone la publicación; escrita a mano descuadraría la sincronía.
  if (/<!--/.test(todo)) errores.push(`${nombre}: sin comentarios «<!-- … -->» (la marca de la viñeta la pone la publicación)`);
  return { fragmento: errores.length ? null : fragmento, errores };
}

/** La versión que sigue: MAJOR si alguna es `mayor`, MINOR si trae algo nuevo o una mejora, PATCH si sólo corrige o es interna. */
export function siguienteVersion(actual, fragmentos) {
  const [ma, mi, pa] = actual.split(".").map(Number);
  if (fragmentos.some((f) => f.mayor)) return `${ma + 1}.0.0`;
  if (fragmentos.some((f) => f.tipo === "nuevo" || f.tipo === "mejora")) return `${ma}.${mi + 1}.0`;
  return `${ma}.${mi}.${pa + 1}`;
}

/** La última versión publicada: el primer `## vX.Y.Z` del CHANGELOG. */
export function versionActual(changelog) {
  const m = changelog.match(/^## v(\d+\.\d+\.\d+)\b/m);
  if (!m) throw new Error("CHANGELOG.md no tiene ningún encabezado «## vX.Y.Z»");
  return m[1];
}

/** Fecha de hoy en RD (UTC−4, sin horario de verano): `{ iso, larga }`. */
export function fechaRD(ahora = new Date()) {
  const rd = new Date(ahora.getTime() - 4 * 3600 * 1000);
  const iso = rd.toISOString().slice(0, 10);
  return { iso, larga: `${rd.getUTCDate()} de ${MESES[rd.getUTCMonth()]} de ${rd.getUTCFullYear()}` };
}

/** Las viñetas públicas de una entrada, cada una con la marca de su id al final. */
const conMarca = (f) => f.changelog.split("\n").filter((l) => l.trim()).map((l) => `${l.trimEnd()} ${marca(f.id)}`).join("\n");

function seccionChangelog(version, larga, fragmentos) {
  const partes = [`## v${version} — ${larga}`, ""];
  for (const tipo of ["nuevo", "mejora", "corregido"]) {
    const de = fragmentos.filter((f) => f.tipo === tipo);
    if (!de.length) continue;
    partes.push(`### ${SECCION[tipo]}`, "", ...de.map(conMarca), "");
  }
  const internos = fragmentos.filter((f) => f.interno).map((f) => f.interno);
  if (internos.length) partes.push("<details>", "<summary>Interno</summary>", "", ...internos, "", "</details>", "");
  return partes.join("\n") + "\n";
}

/** Literal de TypeScript con comillas simples, como el resto del frontend. */
const ts = (s) => `'${String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

function entradasNovedades(version, iso, fragmentos) {
  const visibles = fragmentos.filter((f) => f.tipo !== "interno");
  if (!visibles.length) return "";
  const cabecera = `  // ── ${iso} · v${version} ${"─".repeat(Math.max(4, 66 - iso.length - version.length))}`;
  const una = (f) => [
    "  {",
    `    id: ${ts(f.id)},`,
    `    fecha: ${ts(iso)},`,
    `    version: ${ts(version)},`,
    `    area: ${ts(f.area)},`,
    `    tipo: ${ts(f.tipo)},`,
    "    texto:",
    `      ${ts(f.novedad)},`,
    "  },",
  ].join("\n");
  return [cabecera, ...visibles.map(una)].join("\n") + "\n";
}

/**
 * Publica las entradas: devuelve el CHANGELOG y las novedades nuevos y la versión. Puro (no toca
 * disco) para poder probarlo; `release.mjs` hace la parte de archivos y `publicar.sh` la de git.
 */
export function publicar({ changelog, novedades, fragmentos, ahora = new Date() }) {
  if (!fragmentos.length) throw new Error("No hay entradas que publicar");
  // Una tanda sólo interna no crea versión: cada `## vX.Y.Z` tiene que tener su novedad visible
  // (novedades.test.ts). Espera y sale plegada en «Interno» con la próxima versión visible.
  if (fragmentos.every((f) => f.tipo === "interno")) return { version: null, changelog, novedades };
  // Lo nuevo primero, luego mejoras, arreglos e internas (como las secciones del CHANGELOG); dentro, por id.
  const ordenados = [...fragmentos].sort((a, b) => TIPOS.indexOf(a.tipo) - TIPOS.indexOf(b.tipo) || a.id.localeCompare(b.id));
  const version = siguienteVersion(versionActual(changelog), ordenados);
  const { iso, larga } = fechaRD(ahora);

  const i = changelog.search(/^## v\d+\.\d+\.\d+\b/m);
  const nuevoChangelog = changelog.slice(0, i) + seccionChangelog(version, larga, ordenados) + changelog.slice(i);

  const ancla = "export const NOVEDADES: Novedad[] = [\n";
  const j = novedades.indexOf(ancla);
  if (j < 0) throw new Error("frontend/lib/novedades.ts no tiene «export const NOVEDADES: Novedad[] = [»");
  const k = j + ancla.length;
  const nuevasNovedades = novedades.slice(0, k) + entradasNovedades(version, iso, ordenados) + novedades.slice(k);

  return { version, changelog: nuevoChangelog, novedades: nuevasNovedades };
}
