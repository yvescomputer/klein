#!/usr/bin/env bash
# Use a blank home, a disposable Git project and only loopback networking.
# Takes the scenario to run: machines (the default) or remote-media.
set -euo pipefail
scenario=${1:-machines}
cd "$(dirname "$0")/../.."
repo=$(realpath ../..)
export PATH="$PATH:${XDG_CACHE_HOME:-$HOME/.cache}/klein-ui/usr/bin"
for tool in bwrap Xvfb xvfb-run xauth; do
  command -v "$tool" >/dev/null || { echo "Missing $tool (see test/ui/README.md)" >&2; exit 1; }
done
captures=
scratch=$(mktemp -d /tmp/klein-machines-ui.XXXXXXXX)
cleanup() {
  if [[ -n $captures ]]; then
    cp "$scratch"/shots/*.png "$captures/" 2>/dev/null || true
  fi
  rm -rf "$scratch"
}
trap cleanup EXIT
if [[ ${UI_CAPTURE:-0} == 1 ]]; then
  captures=$(mktemp -d /tmp/klein-captures.XXXXXXXX)
  echo "Private screenshots in $captures"
fi
mkdir "$scratch/profile" "$scratch/shots" "$scratch/fixture"
cp -r "${KLEIN_TEST_DIST:-dist}" "$scratch/dist"
cp "test/ui/$scenario.cjs" test/ui/axe.cjs "$scratch/"
ln -s "$PWD/node_modules" "$scratch/"
echo '{"name":"klein-machines-test","type":"module","main":"'"$scenario"'.cjs"}' > "$scratch/package.json"
node_modules/.bin/esbuild test/fixtures/fake-provider.ts --platform=node --format=esm --outfile="$scratch/fake.mjs"
node_modules/.bin/esbuild src/main/viz-frame.ts --bundle --platform=node --format=esm --log-level=warning --outfile="$scratch/viz-frame.mjs"
timeout 90 bwrap --unshare-all --hostname build --die-with-parent --clearenv \
  --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib /lib64 \
  --dev /dev --proc /proc --tmpfs /tmp --dir /tmp/.X11-unix --tmpfs /run --dir /var/lib/xkb --dir /home/test \
  --ro-bind "$repo" "$repo" --bind "$scratch" /work --chdir /work \
  --ro-bind "$(command -v Xvfb)" /tools/Xvfb --ro-bind "$(command -v xvfb-run)" /tools/xvfb-run \
  --setenv UI_THEME "${UI_THEME:-dark}" --setenv PATH /tools:/usr/bin --setenv SHELL /bin/bash --setenv HOME /home/test --setenv LANG C.UTF-8 \
  xvfb-run -a -s '-extension GLX -screen 0 1920x1200x24' node_modules/electron/dist/electron --no-sandbox --disable-gpu --log-level=3 --user-data-dir=/work/profile .
