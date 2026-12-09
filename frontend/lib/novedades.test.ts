import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NOVEDADES, TIPO_LABEL, VERSION_ACTUAL, fechaLarga, porVersion } from './novedades';

// El changelog vive dos veces a propósito: `CHANGELOG.md` en la raíz para el
// repo y `lib/novedades.ts` para la pantalla `/novedades` (el build sólo ve
// `frontend/`). Esta prueba es lo que impide que se separen. La clave es el id
// de cada entrada: en el CHANGELOG va al final de cada viñeta pública como
// `<!-- id -->`; lo interno va en `<details>` y aquí se descarta.
const CHANGELOG = readFileSync(resolve(__dirname, '../../CHANGELOG.md'), 'utf8');

const MARCA = /<!-- ([a-z0-9]+(?:-[a-z0-9]+)*) -->/g;
const sinInterno = (texto: string) => texto.replace(/<details>[\s\S]*?<\/details>/g, '');
const marcasDe = (texto: string) => Array.from(texto.matchAll(MARCA), (m) => m[1]);
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Cada `## vX.Y.Z — fecha` del CHANGELOG, hasta el siguiente `## `. */
const SECCIONES = CHANGELOG.split(/^(?=## )/m)
  .filter((b) => /^## v\d+\.\d+\.\d+\b/.test(b))
  .map((bloque) => {
    const m = bloque.match(/^## v(\d+\.\d+\.\d+) — (.+)$/m);
    return { version: m?.[1] ?? '', fecha: m?.[2]?.trim() ?? '', bloque, publico: sinInterno(bloque) };
  });

const comparar = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

describe('CHANGELOG.md y lib/novedades.ts hablan de las mismas entradas', () => {
  // Un `<details>` sin cerrar haría que el recorte se tragara la versión
  // siguiente entera y la prueba fallaría con una lista larga y engañosa.
  it('cada <details> del CHANGELOG.md se cierra', () => {
    expect((CHANGELOG.match(/<\/details>/g) ?? []).length).toBe((CHANGELOG.match(/<details>/g) ?? []).length);
  });

  it('cada encabezado de versión es «## vX.Y.Z — <fecha larga>» y no se repite', () => {
    expect(SECCIONES.length).toBeGreaterThan(0);
    for (const s of SECCIONES) expect(s.version, s.bloque.split('\n')[0]).toMatch(SEMVER);
    const versiones = SECCIONES.map((s) => s.version);
    expect(versiones.filter((v, i) => versiones.indexOf(v) !== i)).toEqual([]);
  });

  it('cada viñeta pública lleva exactamente una marca <!-- id --> al final', () => {
    const malas = sinInterno(CHANGELOG)
      .split('\n')
      .filter((l) => l.startsWith('- **'))
      .filter((l) => marcasDe(l).length !== 1 || !/<!-- [a-z0-9-]+ -->$/.test(l.trimEnd()));
    expect(malas).toEqual([]);
  });

  it('no hay enlaces a GitHub ni a PRs (el repo es privado)', () => {
    expect(CHANGELOG).not.toMatch(/github\.com|\[#\d+\]\(/);
    expect(NOVEDADES.filter((n) => /github\.com|https?:\/\//.test(n.texto)).map((n) => n.id)).toEqual([]);
  });

  it('cada versión del CHANGELOG tiene en novedades.ts exactamente sus entradas, con su fecha', () => {
    for (const s of SECCIONES) {
      const enMd = [...new Set(marcasDe(s.publico))].sort();
      const deLaVersion = NOVEDADES.filter((n) => n.version === s.version);
      expect(deLaVersion.map((n) => n.id).sort(), `v${s.version}`).toEqual(enMd);
      for (const n of deLaVersion) expect(fechaLarga(n.fecha), `${n.id}`).toBe(s.fecha);
    }
  });

  it('toda versión de novedades.ts tiene su «## vX.Y.Z» en el CHANGELOG', () => {
    const enMd = new Set(SECCIONES.map((s) => s.version));
    const faltan = [...new Set(NOVEDADES.map((n) => n.version))].filter((v) => !enMd.has(v));
    expect(faltan, `añade «## v${faltan[0]}» al CHANGELOG.md`).toEqual([]);
  });

  it('cada versión tiene al menos una novedad visible (una tanda sólo interna no crea versión)', () => {
    expect(SECCIONES.filter((s) => marcasDe(s.publico).length === 0).map((s) => s.version)).toEqual([]);
  });

  it('una marca sólo aparece en una versión', () => {
    const vistas = new Map<string, string>();
    const repetidas: string[] = [];
    for (const s of SECCIONES)
      for (const id of new Set(marcasDe(s.publico))) {
        if (vistas.has(id)) repetidas.push(id);
        vistas.set(id, s.version);
      }
    expect(repetidas).toEqual([]);
  });

  it('el CHANGELOG va de la versión más nueva a la más vieja', () => {
    const v = SECCIONES.map((s) => s.version);
    for (let i = 1; i < v.length; i++) expect(comparar(v[i - 1], v[i]), `${v[i - 1]} antes de ${v[i]}`).toBeGreaterThan(0);
  });
});

describe('lib/novedades.ts', () => {
  it('cada entrada tiene id único con forma de slug, tipo visible, área y texto', () => {
    const ids = NOVEDADES.map((n) => n.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    for (const n of NOVEDADES) {
      expect(n.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(Object.keys(TIPO_LABEL)).toContain(n.tipo);
      expect(n.area.trim(), n.id).not.toBe('');
      expect(n.texto.trim().length, n.id).toBeGreaterThan(20);
    }
  });

  it('cada fecha es un día real', () => {
    // Ida y vuelta por `Date`: una regex acepta «2026-09-31».
    for (const n of NOVEDADES) {
      expect(new Date(`${n.fecha}T00:00:00Z`).toISOString().slice(0, 10), n.id).toBe(n.fecha);
    }
  });

  it('va de lo más reciente a lo más antiguo, en fecha y en versión, y cada versión tiene una sola fecha', () => {
    const fechas = NOVEDADES.map((n) => n.fecha);
    expect(fechas).toEqual([...fechas].sort().reverse());
    for (let i = 1; i < NOVEDADES.length; i++) {
      expect(comparar(NOVEDADES[i - 1].version, NOVEDADES[i].version), NOVEDADES[i].id).toBeGreaterThanOrEqual(0);
    }
    for (const g of porVersion(NOVEDADES)) expect(new Set(g.entradas.map((n) => n.fecha)).size, `v${g.version}`).toBe(1);
  });

  it('cada versión es SemVer sin «v» ni ceros a la izquierda', () => {
    expect(NOVEDADES.filter((n) => !SEMVER.test(n.version)).map((n) => n.version)).toEqual([]);
    expect(['1.01.0', '01.1.0', '1.1', 'v1.1.0'].filter((v) => SEMVER.test(v))).toEqual([]);
  });

  it('empieza en la v1.0.0, y VERSION_ACTUAL es la primera del CHANGELOG', () => {
    expect(NOVEDADES[NOVEDADES.length - 1].version).toBe('1.0.0');
    expect(VERSION_ACTUAL).toBe(SECCIONES[0].version);
  });

  it('porVersion agrupa sin perder ni reordenar', () => {
    const grupos = porVersion(NOVEDADES);
    expect(grupos.flatMap((g) => g.entradas)).toEqual(NOVEDADES);
    expect(grupos.map((g) => g.version)).toEqual([...new Set(NOVEDADES.map((n) => n.version))]);
  });

  it('la fecha larga sale en español y sin cero a la izquierda', () => {
    expect(fechaLarga('2026-10-29')).toBe('29 de octubre de 2026');
    expect(fechaLarga('2026-12-09')).toBe('9 de diciembre de 2026');
  });
});
