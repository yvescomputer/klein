#!/usr/bin/env bash
# Draws, builds and packs all four fonts into files/. Needs uv; the tools go to a cache folder.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=${KLEIN_FONT_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/klein-typeface}
mkdir -p "$work"
[ -x "$work/venv/bin/fontmake" ] || {
  uv venv -q --python 3.12 "$work/venv"
  uv pip install -q -p "$work/venv/bin/python" fontmake==3.12.2 fonttools==4.69.1 brotli==1.2.1
}
export PYTHONDONTWRITEBYTECODE=1
# One date for every build, so files change only when the drawings do.
export SOURCE_DATE_EPOCH=1798156800
"$work/venv/bin/python" "$here/build.py" "$work/built"
"$work/venv/bin/python" "$here/pack.py" "$work/built" "$here/files"
