#!/usr/bin/env bash
# What Klein's own page makes of the samples: pictures and the place of every line.  reference.sh <out-dir>   THEME=dark|light
# Needs what test/ui/parity/reference.sh needs. Nothing reaches the network.
set -euo pipefail
here=$(dirname "$(realpath "$0")"); mkdir -p "$1"; out=$(realpath "$1"); cd "$here/../../../.."
run=$(mktemp -d /tmp/klein-prose.XXXXXX); trap 'rm -rf "$run"' EXIT
mkdir -p "$run/home" "$run/profile"
node "$here/build.mjs" "$run"
cp "$here/electron.cjs" "$run/main.cjs"
env -i PATH="$PATH" LD_LIBRARY_PATH="${KH_ROOT:+$KH_ROOT/usr/lib/x86_64-linux-gnu}" FONTCONFIG_PATH="${FONTCONFIG_PATH:-}" HOME="$run/home" LANG=C.UTF-8 THEME="${THEME:-dark}" PROSE_DIRS="$run:$out" \
  timeout 150 xvfb-run -a -s "-extension GLX -screen 0 2400x3000x24" "$PWD/node_modules/electron/dist/electron" --no-sandbox --disable-gpu --log-level=3 \
  --force-device-scale-factor=2 --proxy-server=127.0.0.1:9 --user-data-dir="$run/profile" "$run/main.cjs"
