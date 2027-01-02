#!/usr/bin/env bash
# The Electron window's own pictures and layout, which the Hayai window is held against.
#   test/ui/parity/reference.sh <out-dir>      THEME=dark|light SIZE=1440x900
# Like studio/tour.sh, but without bubblewrap: a throwaway home and profile, no session bus, and a proxy that answers nothing.
set -euo pipefail
here=$(dirname "$(realpath "$0")"); mkdir -p "$1"; out=$(realpath "$1"); cd "$here/../../.."
base=$(mktemp -d "${TMPDIR:-/tmp}/klein-ref.XXXXXX"); trap 'rm -rf "$base"' EXIT
IFS=x read -r w h <<< "${SIZE:-1440x900}"; scale=${SCALE:-2}   # at 1 Chromium on Linux rounds every letter's width to whole pixels
# Parallel -a launches can all see the same free display before any server locks it.
# Prefer Xvfb's atomic allocation where xvfb-run exposes it.
display=-a
if xvfb-run --help 2>&1 | grep -q -- --auto-display; then display=--auto-display; fi
part() {
  local part=$1 run=$base/$1 demo= workflow= ; mkdir -p "$run/profile" "$run/home" "$out/$part"
  [[ $part == surfaces ]] && demo=files,document,computer,checklist,review,run
  [[ $part == claude || $part == codex || $part == antigravity ]] && workflow=$part
  echo "{\"version\":2,\"projects\":[],\"chats\":[],\"layout\":{\"tabs\":[]},\"settings\":{\"onboarded\":true,\"telemetryEnabled\":false,\"notifications\":false,\"theme\":\"${THEME:-dark}\"}}" > "$run/profile/workspace.json"
  echo "{\"part\":\"$part\"}" > "$run/tour-part.json"
  cp test/ui/axe.cjs package.json "$run/"; cp "$here/dump.js" "$run/"
  sed -e "s#/work\([/\"]\)#$run\1#g; s#/shots/#$out/$part/#g" test/ui/studio/driver.cjs > "$run/driver.cjs"
  sed -e "s#/work\([/\"]\)#$run\1#g; s#/shots/#$out/$part/#g" \
      -e 's#^  const note = async (where) => {#&  { const f = `'"$out/$part"'/${where.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`; await wait(450); await js("(async () => { const end = Date.now() + 2500; while (Date.now() < end \&\& document.getAnimations().some((a) => a.playState === \\"running\\" \&\& a.effect.getComputedTiming().endTime !== Infinity)) await new Promise((r) => setTimeout(r, 50)); })()"); web.invalidate(); await wait(150); writeFileSync(f + ".png", (await web.capturePage()).toPNG()); writeFileSync(f + ".json", await js(readFileSync("'"$run"'/dump.js", "utf8"))); }#' \
      test/ui/studio/tour.cjs > "$run/scenario.cjs"
  ln -s "$PWD"/{node_modules,src,native,resources,skills,font} "$run/"; cp -r "$base/dist" "$run/dist"
  env -i TMPDIR="$run" PATH="$PATH" LD_LIBRARY_PATH="${KH_ROOT:+$KH_ROOT/usr/lib/x86_64-linux-gnu}" FONTCONFIG_PATH="${FONTCONFIG_PATH:-}" HOME="$run/home" LANG=C.UTF-8 \
    STUDIO_REFERENCE=1 STUDIO_W="$w" STUDIO_H="$h" DEMO_FIXTURE=1 ${demo:+DEMO_PANEL=$demo} ${workflow:+DEMO_WORKFLOW=$workflow} \
    timeout 170 xvfb-run "$display" -s "-extension GLX -screen 0 $((w*scale))x$((h*scale))x24" "$PWD/node_modules/electron/dist/electron" --no-sandbox --disable-gpu --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --log-level=3 \
    --force-device-scale-factor="$scale" --proxy-server=127.0.0.1:9 --user-data-dir="$run/profile" "$run/driver.cjs" > "$out/$part/log.txt" 2>&1 || { echo "$part failed"; tail -5 "$out/$part/log.txt"; return 1; }
}
mkdir "$base/b"; ln -s "$PWD"/{node_modules,src,native,resources,skills,font} "$base/b/"; (cd "$base/b" && node "$OLDPWD/test/ui/studio/build.mjs" "$OLDPWD/dist"); mv "$base/b/dist" "$base/dist"
pids=(); for p in ${PARTS:-chat start settings dialogs panels surfaces claude codex antigravity}; do part "$p" & pids+=($!); done
status=0; for p in "${pids[@]}"; do wait "$p" || status=1; done; exit $status
