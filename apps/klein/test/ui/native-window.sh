#!/usr/bin/env bash
# The service with KLEIN_WINDOW=hayai, and the window's own connection, types and actions against it, without a picture
# (window/crates/app/examples/service.rs). A throwaway home and profile, a made-up agent, no session bus, and a proxy
# that answers nothing.
#   bash test/ui/native-window.sh      needs cargo, Xvfb, xvfb-run and xauth
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="$PATH:${XDG_CACHE_HOME:-$HOME/.cache}/klein-ui/usr/bin"
program=$(cd window && cargo build -q -p klein-app --example service --message-format=json | sed -n 's/.*"executable":"\([^"]*\)".*/\1/p' | tail -1)
scratch=$(mktemp -d /tmp/klein-native.XXXXXXXX)
# The process that keeps the agents outlives a window that failed.
cleanup() { pkill -f -- "--user-data-dir=$scratch/profile" || true; rm -rf "$scratch"; }
trap cleanup EXIT
mkdir "$scratch"/{profile,home,state,project}
cp build.mjs package.json "$scratch/"
ln -s "$PWD"/{node_modules,src,native,resources,skills,font} "$scratch/"
(cd "$scratch" && node build.mjs)
node_modules/.bin/esbuild test/fixtures/fake-provider.ts --platform=node --format=esm --log-level=warning --outfile="$scratch/fake.mjs"
cp test/ui/native-window.cjs "$scratch/main.cjs"
echo '{"name":"klein-test","type":"module","main":"main.cjs"}' > "$scratch/package.json"
cat > "$scratch/profile/workspace.json" <<JSON
{"version":2,"projects":[{"id":"test","name":"Test","path":"$scratch/project","createdAt":1,"updatedAt":1}],
"settings":{"onboarded":true,"theme":"dark","telemetryEnabled":false,"checkpoints":false,"generatedTitles":false,"notifications":false,"autoPermission":{"enabled":false}},
"chats":[{"id":"40af1cb3-5a0c-4d9a-84fb-465d65f21181","projectId":"test","connectionId":"local","provider":"pi","mode":"ask","title":"Example","createdAt":1,"updatedAt":1,"transcript":[{"role":"user","text":"Hello"},{"role":"assistant","text":"Welcome back"}]}],
"layout":{"activeTabId":"tab","tabs":[{"id":"tab","chatId":"40af1cb3-5a0c-4d9a-84fb-465d65f21181","projectId":"test","connectionId":"local"}]}}
JSON
status=0
(cd "$scratch" && env -i PATH="$PATH" LD_LIBRARY_PATH="${KH_ROOT:+$KH_ROOT/usr/lib/x86_64-linux-gnu}" FONTCONFIG_PATH="${FONTCONFIG_PATH:-}" \
  HOME="$scratch/home" LANG=C.UTF-8 KLEIN_WINDOW=hayai KLEIN_WINDOW_BIN="$program" KLEIN_TEST_STATE="$scratch/state" \
  timeout 50 xvfb-run -a -s "-extension GLX -screen 0 1440x900x24" node_modules/electron/dist/electron --no-sandbox --disable-gpu \
  --log-level=3 --proxy-server=127.0.0.1:9 --user-data-dir="$scratch/profile" .) || status=$?
if [[ -e $scratch/state/failed ]]; then cat "$scratch/state/failed" >&2; exit 1; fi
[[ $status == 0 ]] || { echo "Klein ended with $status" >&2; exit 1; }
[[ -e $scratch/state/second ]] || { echo "The window wasn't started again" >&2; exit 1; }
node -e '
  const { window: windowBounds } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  if (windowBounds?.width !== 1011 || windowBounds.height !== 701) throw new Error("The size was not saved: " + JSON.stringify(windowBounds));
' "$scratch/profile/workspace.json"
echo "Two windows, one service: ok"
