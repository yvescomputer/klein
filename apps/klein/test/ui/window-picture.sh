#!/usr/bin/env bash
# The real klein-window against the real service, both started as Klein starts them, and a picture of the screen.
# A throwaway home and profile, a made-up agent, no session bus, and a proxy that answers nothing.
#   bash test/ui/window-picture.sh [picture.png]      needs cargo, Xvfb, xvfb-run and xauth
# THEME=light for the other one. KLEIN_WINDOW_BIN takes a program that is already built.
set -euo pipefail
picture=$(realpath -m "${1:-/tmp/klein-window.png}")
cd "$(dirname "$0")/../.."
export PATH="$PATH:${XDG_CACHE_HOME:-$HOME/.cache}/klein-ui/usr/bin"
program=${KLEIN_WINDOW_BIN:-$(cd window && cargo build -q -p klein-window --bin klein-window --message-format=json | sed -n 's/.*"executable":"\([^"]*\)".*/\1/p' | tail -1)}
theme=${THEME:-dark}
scratch=$(mktemp -d /tmp/klein-picture.XXXXXXXX)
# The process that keeps the agents outlives a window that failed.
cleanup() { pkill -f -- "--user-data-dir=$scratch/profile" || true; rm -rf "$scratch"; }
trap cleanup EXIT
mkdir "$scratch"/{profile,home,state,project}
cp build.mjs package.json "$scratch/"
ln -s "$PWD"/{node_modules,src,native,resources,skills,font} "$scratch/"
(cd "$scratch" && node build.mjs)
node_modules/.bin/esbuild test/fixtures/fake-provider.ts --platform=node --format=esm --log-level=warning --outfile="$scratch/fake.mjs"
cp test/ui/window-picture.cjs "$scratch/main.cjs"
echo '{"name":"klein-test","type":"module","main":"main.cjs"}' > "$scratch/package.json"
chat() { echo "{\"id\":\"$1\",\"projectId\":\"test\",\"connectionId\":\"local\",\"provider\":\"pi\",\"mode\":\"ask\",\"title\":\"$2\",\"createdAt\":1,\"updatedAt\":$3,\"transcript\":[{\"role\":\"user\",\"text\":\"Hello\"},{\"role\":\"assistant\",\"text\":\"Welcome back\"}]}"; }
cat > "$scratch/profile/workspace.json" <<JSON
{"version":2,"projects":[{"id":"test","name":"atlas","path":"$scratch/project","createdAt":1,"updatedAt":1}],
"settings":{"onboarded":true,"theme":"$theme","telemetryEnabled":false,"checkpoints":false,"generatedTitles":false,"notifications":false,"autoPermission":{"enabled":false}},
"chats":[$(chat 40af1cb3-5a0c-4d9a-84fb-465d65f21181 "Retry the fetch helper" 3),$(chat 40af1cb3-5a0c-4d9a-84fb-465d65f21182 "Sort the list" 2)],
"layout":{"activeTabId":"tab","tabs":[{"id":"tab","chatId":"40af1cb3-5a0c-4d9a-84fb-465d65f21181","projectId":"test","connectionId":"local"}]}}
JSON
status=0
(cd "$scratch" && env -i PATH="$PATH" LD_LIBRARY_PATH="${KH_ROOT:+$KH_ROOT/usr/lib/x86_64-linux-gnu}" FONTCONFIG_PATH="${FONTCONFIG_PATH:-}" \
  HOME="$scratch/home" LANG=C.UTF-8 KLEIN_WINDOW=hayai KLEIN_WINDOW_BIN="$program" KLEIN_TEST_STATE="$scratch/state" HAYAI_PLATFORM=x11 \
  timeout 50 xvfb-run -a -s "-extension GLX -screen 0 1440x900x24" node_modules/electron/dist/electron --no-sandbox --disable-gpu \
  --log-level=3 --proxy-server=127.0.0.1:9 --user-data-dir="$scratch/profile" .) || status=$?
if [[ -e $scratch/state/failed ]]; then cat "$scratch/state/failed" >&2; exit 1; fi
[[ $status == 0 && -e $scratch/state/screen.png ]] || { echo "Klein ended with $status and no picture" >&2; exit 1; }
cp "$scratch/state/screen.png" "$picture"
echo "A window, its picture and a clean end: $picture"
