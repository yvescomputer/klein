#!/usr/bin/env bash
# The pages the service draws for a native window (src/main/native-surfaces.ts), as they come out of that window: a web
# page, a PDF and a remote screen's video (window/crates/panes/examples/pages_service.rs). Everything made up, as in
# native-window.sh.
#   bash test/ui/native-panes.sh [folder for its pictures]      needs cargo, Xvfb, xvfb-run and xauth
set -euo pipefail
[[ -n ${1:-} ]] && mkdir -p "$1" && pictures=$(realpath "$1")
cd "$(dirname "$0")/../.."
export PATH="$PATH:${XDG_CACHE_HOME:-$HOME/.cache}/klein-ui/usr/bin"
program=$(cd window && cargo build -q -p klein-panes --example pages_service --message-format=json | sed -n 's/.*"executable":"\([^"]*\)".*/\1/p' | tail -1)
scratch=$(mktemp -d /tmp/klein-panes.XXXXXXXX)
cleanup() { pkill -f -- "--user-data-dir=$scratch/profile" || true; rm -rf "$scratch"; }
trap cleanup EXIT
mkdir "$scratch"/{profile,home,state,project}
cp build.mjs package.json "$scratch/"
ln -s "$PWD"/{node_modules,src,native,resources,skills,font} "$scratch/"
(cd "$scratch" && node build.mjs)
node_modules/.bin/esbuild test/fixtures/fake-provider.ts --platform=node --format=esm --log-level=warning --outfile="$scratch/fake.mjs"
cp test/ui/native-window.cjs "$scratch/main.cjs"
echo '{"name":"klein-test","type":"module","main":"main.cjs"}' > "$scratch/package.json"
# One page of 612 by 792 with two lines of large print.
printf '%s\n' '%PDF-1.4' '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj' '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj' \
  '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj' \
  '4 0 obj<</Length 79>>stream' 'BT /F1 48 Tf 72 640 Td (A page of print) Tj 0 -80 Td (and a second line) Tj ET ' 'endstream endobj' \
  '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold>>endobj' 'trailer<</Root 1 0 R>>' '%%EOF' > "$scratch/project/paper.pdf"
cat > "$scratch/profile/workspace.json" <<JSON
{"version":2,"projects":[{"id":"test","name":"Test","path":"$scratch/project","createdAt":1,"updatedAt":1}],
"settings":{"onboarded":true,"theme":"dark","telemetryEnabled":false,"checkpoints":false,"generatedTitles":false,"notifications":false,"autoPermission":{"enabled":false}},
"chats":[{"id":"40af1cb3-5a0c-4d9a-84fb-465d65f21181","projectId":"test","connectionId":"local","provider":"pi","mode":"ask","title":"Example","createdAt":1,"updatedAt":1,"transcript":[{"role":"user","text":"Hello"},{"role":"assistant","text":"Welcome back"}]}],
"layout":{"activeTabId":"tab","tabs":[{"id":"tab","chatId":"40af1cb3-5a0c-4d9a-84fb-465d65f21181","projectId":"test","connectionId":"local"}]}}
JSON
status=0
(cd "$scratch" && env -i PATH="$PATH" LD_LIBRARY_PATH="${KH_ROOT:+$KH_ROOT/usr/lib/x86_64-linux-gnu}" FONTCONFIG_PATH="${FONTCONFIG_PATH:-}" \
  HOME="$scratch/home" LANG=C.UTF-8 KLEIN_WINDOW=hayai KLEIN_WINDOW_BIN="$program" KLEIN_TEST_STATE="$scratch/state" \
  timeout 80 xvfb-run -a -s "-extension GLX -screen 0 1440x900x24" node_modules/electron/dist/electron --no-sandbox --disable-gpu \
  --log-level=3 --proxy-server=127.0.0.1:9 --user-data-dir="$scratch/profile" .) || status=$?
[[ -z ${pictures:-} ]] || cp "$scratch"/state/*.png "$pictures/" 2>/dev/null || true
if [[ -e $scratch/state/failed ]]; then cat "$scratch/state/failed" >&2; exit 1; fi
[[ $status == 0 ]] || { echo "Klein ended with $status" >&2; exit 1; }
[[ -e $scratch/state/done ]] || { echo "The panes weren't all there" >&2; exit 1; }
echo "Pages drawn for the window: ok"
