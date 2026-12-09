import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fechaRD, leerFragmento, publicar, siguienteVersion, type Fragmento } from '../../scripts/release/changelog.mjs';

// Las entradas de `changelog.d/` se publican al desplegar (scripts/release/publicar.sh). Esta
// prueba es la compuerta antes de unir la rama: si una entrada está mal escrita, falla AQUÍ y no
// en medio del despliegue.
const RAIZ = resolve(__dirname, '../..');
const DIR = resolve(RAIZ, 'changelog.d');
const CHANGELOG = readFileSync(resolve(RAIZ, 'CHANGELOG.md'), 'utf8');
const NOVEDADES_TS = readFileSync(resolve(__dirname, 'novedades.ts'), 'utf8');

const ENTRADA = (id: string, tipo: string, extra = '') => `---
id: ${id}
tipo: ${tipo}
area: Préstamos
${extra}---

## Changelog

- **Préstamos** — Algo que el personal nota.

## Novedad

Algo que el personal nota,
contado en un párrafo.

## Interno

- Lo técnico (abc1234).
`;
const INTERNA = (id: string) => `---\nid: ${id}\ntipo: interno\n---\n\n## Interno\n\n- Pruebas más rápidas (abc1234).\n`;
const leer = (texto: string, nombre: string) => {
  const r = leerFragmento(texto, nombre);
  expect(r.errores).toEqual([]);
  return r.fragmento as Fragmento;
};
const errores = (texto: string, nombre: string) => leerFragmento(texto, nombre).errores.join(' ');

describe('las entradas de changelog.d/ del repo', () => {
  const archivos = readdirSync(DIR).filter((f) => f.endsWith('.md') && f !== 'README.md');
  it.each(archivos.length ? archivos : ['(ninguna)'])('%s está bien escrita', (f) => {
    if (f === '(ninguna)') return;
    expect(leerFragmento(readFileSync(resolve(DIR, f), 'utf8'), f.replace(/\.md$/, '')).errores).toEqual([]);
  });

  it('ninguna entrada es de un id que ya está publicado en el CHANGELOG', () => {
    const ya = archivos.map((f) => f.replace(/\.md$/, '')).filter((id) => CHANGELOG.includes(`<!-- ${id} -->`));
    expect(ya).toEqual([]);
  });
});

describe('la plantilla', () => {
  it('la de changelog.d/README.md, copiada tal cual, es una entrada válida', () => {
    const readme = readFileSync(resolve(DIR, 'README.md'), 'utf8');
    const plantilla = readme.match(/```markdown\n([\s\S]*?)\n```/)![1] + '\n';
    expect(leerFragmento(plantilla, 'mi-rama').errores).toEqual([]);
  });
});

describe('leerFragmento', () => {
  it('lee una entrada bien escrita y junta el párrafo de la novedad', () => {
    const f = leer(ENTRADA('f9-prueba', 'corregido'), 'f9-prueba');
    expect(f).toMatchObject({ id: 'f9-prueba', tipo: 'corregido', area: 'Préstamos', mayor: false });
    expect(f.novedad).toBe('Algo que el personal nota, contado en un párrafo.');
  });

  it('dice qué falta, con el nombre del archivo', () => {
    expect(errores(ENTRADA('f9-a', 'nuevo'), 'f9-b')).toMatch(/f9-b: el archivo tiene que llamarse f9-a\.md/);
    expect(errores(ENTRADA('F9_A', 'nuevo'), 'F9_A')).toMatch(/minúsculas, números y guiones/);
    expect(errores(ENTRADA('f9-a', 'arreglo'), 'f9-a')).toMatch(/«tipo:» tiene que ser/);
    expect(errores('sin cabecera', 'f9-a')).toMatch(/falta la cabecera/);
    expect(errores(ENTRADA('f9-a', 'nuevo').replace('id: f9-a\n', ''), 'f9-a')).toMatch(/falta «id:»/);
    expect(errores(ENTRADA('f9-a', 'nuevo').replace('area: Préstamos\n', ''), 'f9-a')).toMatch(/falta «area:»/);
    expect(errores(ENTRADA('f9-a', 'nuevo').replace(/## Novedad[\s\S]*?## Interno/, '## Interno'), 'f9-a')).toMatch(/falta la sección «## Novedad»/);
  });

  it('las viñetas públicas van en una línea y empiezan con «- **Área**»', () => {
    const sinNegrita = ENTRADA('f9-a', 'nuevo').replace('- **Préstamos** — Algo', '- Préstamos — Algo');
    expect(errores(sinNegrita, 'f9-a')).toMatch(/empieza con «- \*\*Área\*\*»/);
    const partida = ENTRADA('f9-a', 'nuevo').replace('el personal nota.\n\n## Novedad', 'el personal\n  nota.\n\n## Novedad');
    expect(errores(partida, 'f9-a')).toMatch(/una sola línea/);
  });

  it('rechaza enlaces a GitHub o a PRs, marcas escritas a mano y la clave «productos» de NexFacturas', () => {
    const conEnlace = ENTRADA('f9-a', 'nuevo').replace('el personal nota.', 'el personal nota. [#12](https://github.com/x/y/pull/12)');
    expect(errores(conEnlace, 'f9-a')).toMatch(/sin enlaces a GitHub/);
    expect(errores(ENTRADA('f9-a', 'nuevo').replace('- Lo técnico', '- Ver https://github.com/x/y'), 'f9-a')).toMatch(/sin enlaces a GitHub/);
    expect(errores(ENTRADA('f9-a', 'nuevo').replace('el personal nota.', 'el personal nota. <!-- f9-a -->'), 'f9-a')).toMatch(/sin comentarios/);
    expect(errores(ENTRADA('f9-a', 'nuevo', 'productos: crediflux\n'), 'f9-a')).toMatch(/«productos:» no es una clave/);
  });

  it('rechaza claves y secciones desconocidas o repetidas, «mayor» raro e «interno» con parte pública o con «mayor»', () => {
    expect(errores(ENTRADA('f9-a', 'nuevo', 'tipo: interno\n'), 'f9-a')).toMatch(/«tipo:» está dos veces/);
    const repetida = ENTRADA('f9-a', 'nuevo').replace('## Novedad', '## Changelog\n\n- **x** — z.\n\n## Novedad');
    expect(errores(repetida, 'f9-a')).toMatch(/«## Changelog» está dos veces/);
    expect(errores(ENTRADA('f9-a', 'nuevo').replace('## Interno', '## Notas'), 'f9-a')).toMatch(/«## Notas» no es una sección/);
    expect(errores(ENTRADA('f9-a', 'nuevo', 'mayor: sí\n'), 'f9-a')).toMatch(/«mayor:» es true o false/);
    expect(errores(ENTRADA('f9-a', 'interno'), 'f9-a')).toMatch(/una entrada «interno» no lleva/);
    expect(errores(INTERNA('f9-a').replace('tipo: interno\n', 'tipo: interno\nmayor: true\n'), 'f9-a')).toMatch(/no puede ser «mayor»/);
    expect(errores(`---\nid: f9-a\ntipo: interno\n---\n`, 'f9-a')).toMatch(/necesita su sección «## Interno»/);
  });

  it('tolera CRLF y un «#» dentro de un valor; el comentario va tras dos espacios', () => {
    const f = leer(ENTRADA('f9-a', 'corregido').replace('area: Préstamos', 'area: Cuota #2  # comentario').replace(/\n/g, '\r\n'), 'f9-a');
    expect(f.area).toBe('Cuota #2');
  });

  it('una entrada interna sólo necesita «## Interno»', () => {
    expect(leer(INTERNA('f9-a'), 'f9-a').tipo).toBe('interno');
  });
});

describe('siguienteVersion', () => {
  const f = (tipo: Fragmento['tipo'], mayor = false) => ({ tipo, mayor }) as Fragmento;
  it('PATCH si sólo corrige o es interna; MINOR si hay algo nuevo o una mejora; MAJOR si es «mayor»', () => {
    expect(siguienteVersion('1.0.0', [f('corregido'), f('interno')])).toBe('1.0.1');
    expect(siguienteVersion('1.0.1', [f('corregido'), f('mejora')])).toBe('1.1.0');
    expect(siguienteVersion('1.1.0', [f('nuevo')])).toBe('1.2.0');
    expect(siguienteVersion('1.2.3', [f('corregido', true)])).toBe('2.0.0');
  });
});

describe('publicar', () => {
  const ahora = new Date('2026-12-10T02:30:00Z'); // 9 de diciembre, 22:30 en RD

  /** Las reglas de novedades.test.ts sobre la SALIDA: cada versión del CHANGELOG tiene sus ids en novedades.ts. */
  const idsMd = (changelog: string, version: string) => {
    const bloque = changelog.split(/^(?=## )/m).find((b) => b.startsWith(`## v${version} `))!.replace(/<details>[\s\S]*?<\/details>/g, '');
    return [...new Set([...bloque.matchAll(/<!-- ([a-z0-9-]+) -->/g)].map((m) => m[1]))].sort();
  };
  const idsTs = (novedades: string, version: string) =>
    [...novedades.matchAll(/id: '([a-z0-9-]+)',\n {4}fecha: '[\d-]+',\n {4}version: '([\d.]+)'/g)].filter((m) => m[2] === version).map((m) => m[1]).sort();

  it('usa la fecha de RD, no la de UTC', () => {
    expect(fechaRD(ahora)).toEqual({ iso: '2026-12-09', larga: '9 de diciembre de 2026' });
  });

  it('escribe la versión siguiente arriba del CHANGELOG y de las novedades, con la marca en cada viñeta', () => {
    const fragmentos = [leer(ENTRADA('aa-arreglo', 'corregido'), 'aa-arreglo'), leer(ENTRADA('zz-nuevo', 'nuevo'), 'zz-nuevo')];
    const r = publicar({ changelog: CHANGELOG, novedades: NOVEDADES_TS, fragmentos, ahora });
    const [ma, mi] = CHANGELOG.match(/^## v(\d+)\.(\d+)\.\d+/m)!.slice(1).map(Number);
    expect(r.version).toBe(`${ma}.${mi + 1}.0`);

    // CHANGELOG: la sección nueva va justo antes de la última versión, con Nuevo antes que Corregido
    expect(r.changelog.startsWith(CHANGELOG.slice(0, CHANGELOG.search(/^## v/m)))).toBe(true);
    const seccion = r.changelog.split(/^(?=## )/m).find((b) => b.startsWith(`## v${r.version} `))!;
    expect(seccion.split('\n')[0]).toBe(`## v${r.version} — 9 de diciembre de 2026`);
    expect(seccion.indexOf('### Nuevo')).toBeLessThan(seccion.indexOf('### Corregido'));
    expect(seccion).toContain('- **Préstamos** — Algo que el personal nota. <!-- zz-nuevo -->');
    expect(seccion).toContain('<details>');
    expect(r.changelog.match(/<details>/g)!.length).toBe(r.changelog.match(/<\/details>/g)!.length);

    // novedades.ts: dos entradas nuevas, lo nuevo antes que lo corregido, con la versión y la fecha de RD
    expect(r.novedades.indexOf("id: 'zz-nuevo'")).toBeLessThan(r.novedades.indexOf("id: 'aa-arreglo'"));
    expect(r.novedades.indexOf("id: 'aa-arreglo'")).toBeLessThan(r.novedades.indexOf("id: 'v1-acceso'"));
    expect(r.novedades).toContain("fecha: '2026-12-09',");
    expect(idsTs(r.novedades, r.version!)).toEqual(['aa-arreglo', 'zz-nuevo']);
    expect(idsTs(r.novedades, r.version!)).toEqual(idsMd(r.changelog, r.version!));
  });

  it('escapa las comillas simples del texto de la novedad', () => {
    const f = leer(ENTRADA('f9-a', 'nuevo').replace('contado en un párrafo.', "con una 'comilla' y una \\ barra."), 'f9-a');
    const r = publicar({ changelog: CHANGELOG, novedades: NOVEDADES_TS, fragmentos: [f], ahora });
    expect(r.novedades).toContain("con una \\'comilla\\' y una \\\\ barra.'");
  });

  it('varias tandas seguidas: la segunda sale encima de la primera, con la versión siguiente', () => {
    const uno = publicar({ changelog: CHANGELOG, novedades: NOVEDADES_TS, fragmentos: [leer(ENTRADA('f9-a', 'corregido'), 'f9-a')], ahora });
    const dos = publicar({ changelog: uno.changelog, novedades: uno.novedades, fragmentos: [leer(ENTRADA('f9-b', 'corregido'), 'f9-b')], ahora });
    const [a, b, c] = uno.version!.split('.').map(Number);
    expect(dos.version).toBe(`${a}.${b}.${c + 1}`);
    expect(dos.changelog.search(`## v${dos.version} `)).toBeLessThan(dos.changelog.search(`## v${uno.version} `));
  });

  it('una tanda sólo interna no crea versión: espera', () => {
    const r = publicar({ changelog: CHANGELOG, novedades: NOVEDADES_TS, fragmentos: [leer(INTERNA('f9-a'), 'f9-a')], ahora });
    expect(r).toEqual({ version: null, changelog: CHANGELOG, novedades: NOVEDADES_TS });
  });

  it('con una visible al lado, la interna sale plegada en «Interno» y no en Novedades', () => {
    const r = publicar({ changelog: CHANGELOG, novedades: NOVEDADES_TS, fragmentos: [leer(INTERNA('f9-i'), 'f9-i'), leer(ENTRADA('f9-v', 'corregido'), 'f9-v')], ahora });
    const seccion = r.changelog.split(/^(?=## )/m).find((b) => b.startsWith(`## v${r.version} `))!;
    expect(seccion.slice(seccion.indexOf('<details>'))).toContain('- Pruebas más rápidas (abc1234).');
    expect(r.novedades).not.toContain("id: 'f9-i'");
    expect(idsMd(r.changelog, r.version!)).toEqual(['f9-v']);
  });
});
