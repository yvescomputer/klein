#!/usr/bin/env bash
# The window of Electron and the one of Hayai beside each other: the same service, profile, made-up agent and screen.
#   bash test/ui/bench/run.sh [results.json]     needs cargo, Xvfb, xauth, cc and python3
# RUNS=10 how often each is started, TURNS=300 how long the open chat is, KLEIN_WINDOW_BIN for a program already built,
# BENCH_ARGS for bench.py, such as --pictures <folder>.
# Both are measured from outside, by what is on the screen and what the system says of the processes. Nothing else
# should be busy on the computer meanwhile. Both draw without a graphics card here, so this says nothing of one that has it.
set -euo pipefail
out=$(realpath -m "${1:-/tmp/klein-bench.json}")
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../../.."
export PATH="$PATH:${XDG_CACHE_HOME:-$HOME/.cache}/klein-ui/usr/bin"
if [[ -z ${KLEIN_WINDOW_BIN:-} ]]; then
  (cd window && cargo build --release --locked -q -p klein-window)
  KLEIN_WINDOW_BIN="${CARGO_TARGET_DIR:-$PWD/window/target}/release/klein-window"
fi
scratch=$(mktemp -d /tmp/klein-bench.XXXXXXXX)
cleanup() { pkill -f -- "$scratch/" || true; [[ -z ${screen:-} ]] || kill "$screen" || true; sleep 0.5; rm -rf "$scratch"; }
trap cleanup EXIT
mkdir "$scratch"/{app,project}
cp build.mjs package.json "$scratch/app/"
ln -s "$PWD"/{node_modules,src,native,resources,skills,font} "$scratch/app/"
(cd "$scratch/app" && node build.mjs)
node_modules/.bin/esbuild test/fixtures/fake-provider.ts --platform=node --format=esm --log-level=warning --outfile="$scratch/app/fake.mjs"
cat > "$scratch/app/main.cjs" <<'JS'
// Klein as it is, with a made-up agent.
import("./fake.mjs").then(({ installFakeProvider, setModelSupport }) => {
  installFakeProvider();
  setModelSupport(true);
  return import("./dist/main.js");
});
JS
echo '{"name":"klein-bench","type":"module","main":"main.cjs"}' > "$scratch/app/package.json"
cc -O2 -o "$scratch/watch" "$here/watch.c" ${WATCH_LIBS:--lX11 -lXtst}
display=:$((90 + RANDOM % 400))
Xvfb "$display" -extension GLX -screen 0 1440x900x24 -nolisten tcp >/dev/null 2>&1 & screen=$!
sleep 1
DISPLAY=$display python3 -I "$here/bench.py" --scratch "$scratch" --electron "$PWD/node_modules/electron/dist/electron" \
  --window "$KLEIN_WINDOW_BIN" --runs "${RUNS:-10}" --turns "${TURNS:-300}" --out "$out" ${BENCH_ARGS:-}
