#!/usr/bin/env node
// Publica las entradas de `changelog.d/` al desplegar (lo corre `publicar.sh`, a mano). Escribe
// CHANGELOG.md y frontend/lib/novedades.ts, borra las entradas publicadas e imprime la versión.
// El commit y el tag los hace `publicar.sh`.
//
//   node scripts/release/release.mjs              → publica
//   node scripts/release/release.mjs --revisar    → sólo valida (sale con 1 si alguna está mal)
//   node scripts/release/release.mjs --siguiente  → imprime la versión que saldría, sin escribir nada
//
// Con RELEASE_OUTPUT=<archivo> deja también `version=…` e `ids=…` en ese archivo (para el script).
import { readFileSync, readdirSync, writeFileSync, unlinkSync, appendFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { leerFragmento, publicar, siguienteVersion, versionActual } from "./changelog.mjs";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIR = join(RAIZ, "changelog.d");
const CHANGELOG = join(RAIZ, "CHANGELOG.md");
const NOVEDADES = join(RAIZ, "frontend", "lib", "novedades.ts");

const archivos = readdirSync(DIR).filter((f) => f.endsWith(".md") && f !== "README.md").sort();
const leidos = archivos.map((f) => leerFragmento(readFileSync(join(DIR, f), "utf8"), f.replace(/\.md$/, "")));
const errores = leidos.flatMap((l) => l.errores);
if (errores.length) {
  console.error("Entradas de changelog mal escritas:\n" + errores.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}
const fragmentos = leidos.map((l) => l.fragmento);
const visibles = fragmentos.filter((f) => f.tipo !== "interno");

if (process.argv.includes("--revisar")) {
  const changelog = readFileSync(CHANGELOG, "utf8");
  const sale = visibles.length ? `saldrían en la v${siguienteVersion(versionActual(changelog), fragmentos)}` : "no crean versión todavía";
  console.log(`${archivos.length} entrada(s) bien escritas${archivos.length ? `; ${sale}` : ""}.`);
  process.exit(0);
}
if (process.argv.includes("--siguiente")) {
  // Vacío = no hay nada que publicar (o sólo internas).
  if (visibles.length) console.log(siguienteVersion(versionActual(readFileSync(CHANGELOG, "utf8")), fragmentos));
  process.exit(0);
}
if (!archivos.length) {
  console.log("No hay entradas que publicar.");
  process.exit(0);
}

const { version, changelog, novedades } = publicar({
  changelog: readFileSync(CHANGELOG, "utf8"),
  novedades: readFileSync(NOVEDADES, "utf8"),
  fragmentos,
});
if (!version) {
  console.log("Sólo hay entradas internas: esperan a la próxima versión visible.");
  process.exit(0);
}
writeFileSync(CHANGELOG, changelog);
writeFileSync(NOVEDADES, novedades);
for (const f of archivos) unlinkSync(join(DIR, f));

const ids = fragmentos.map((f) => f.id).sort();
console.log(`v${version} (${ids.join(", ")})`);
if (process.env.RELEASE_OUTPUT) appendFileSync(process.env.RELEASE_OUTPUT, `version=${version}\nids=${ids.join(", ")}\n`);
