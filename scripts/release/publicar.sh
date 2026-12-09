#!/usr/bin/env bash
# Publica las entradas de changelog.d/ en el despliegue: calcula la versión, escribe CHANGELOG.md y
# frontend/lib/novedades.ts, borra las entradas, hace el commit `release: vX.Y.Z (<ids>)` y crea el
# tag anotado `vX.Y.Z`. NO empuja: eso lo hace el paso del despliegue (docs/deployment/VPS.md §8).
#
#   scripts/release/publicar.sh
#
# Se niega si hay cambios fuera de esos archivos (el commit de release sólo mueve texto) o si el tag
# ya existe, aquí o en el remoto.
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$RAIZ"

PROPIOS='^(CHANGELOG\.md|frontend/lib/novedades\.ts|changelog\.d/.*)$'

# 1) Árbol limpio fuera de lo que toca la publicación.
ajenos=$(git status --porcelain --untracked-files=all | cut -c4- | sed 's/^"\(.*\)"$/\1/; s/.* -> //' | grep -Ev "$PROPIOS" || true)
if [ -n "$ajenos" ]; then
  echo "Hay cambios sin commitear fuera de CHANGELOG.md, frontend/lib/novedades.ts y changelog.d/:" >&2
  echo "$ajenos" | sed 's/^/  /' >&2
  echo "Commitéalos o guárdalos antes de publicar." >&2
  exit 1
fi

# 2) Entradas bien escritas y versión que saldría.
node scripts/release/release.mjs --revisar
V=$(node scripts/release/release.mjs --siguiente)
if [ -z "$V" ]; then
  echo "Nada que publicar (no hay entradas, o sólo internas: esperan a la próxima versión visible)."
  exit 0
fi

# 3) El tag no puede existir ya, ni aquí ni en el remoto.
if git rev-parse -q --verify "refs/tags/v$V" >/dev/null; then
  echo "El tag v$V ya existe aquí: el CHANGELOG y los tags no coinciden. Revisar a mano." >&2
  exit 1
fi
REMOTO="${REMOTO:-$(git remote | grep -m1 -E '^(github|origin)$' || true)}"
if [ -n "$REMOTO" ] && [ -z "${SIN_REMOTO:-}" ]; then
  # `ls-remote --exit-code` sale con 2 si el tag NO está; otro código es un fallo de red o permisos.
  codigo=0; git ls-remote --exit-code --tags "$REMOTO" "refs/tags/v$V" >/dev/null 2>&1 || codigo=$?
  if [ "$codigo" = 0 ]; then
    echo "El tag v$V ya existe en $REMOTO. Revisar a mano (¿falta un git pull/fetch --tags?)." >&2
    exit 1
  elif [ "$codigo" != 2 ]; then
    echo "No se pudo consultar los tags de $REMOTO (código $codigo). Sin red: SIN_REMOTO=1 $0" >&2
    exit 1
  fi
fi

# 4) Publicar, commit y tag.
SALIDA=$(mktemp)
trap 'rm -f "$SALIDA"' EXIT
RELEASE_OUTPUT="$SALIDA" node scripts/release/release.mjs
V2=$(sed -n 's/^version=//p' "$SALIDA")
IDS=$(sed -n 's/^ids=//p' "$SALIDA")
if [ "$V2" != "$V" ]; then
  echo "La versión publicada (v$V2) no es la calculada (v$V). Revisar a mano antes de commitear." >&2
  exit 1
fi
git add -A CHANGELOG.md frontend/lib/novedades.ts changelog.d
git commit -q -m "release: v$V ($IDS)"
git tag -a "v$V" -m "v$V ($IDS)"
echo "Publicada v$V ($IDS): commit $(git rev-parse --short HEAD) y tag v$V, sin empujar."
echo "Siguiente: git push ${REMOTO:-github} HEAD:v2 v$V   (la rama de producción; ver docs/deployment/VPS.md §8)"
