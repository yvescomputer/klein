#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
repo=$(realpath ../..)
# An extracted Xvfb package can live here on hosts without a system install.
export PATH="$PATH:${XDG_CACHE_HOME:-$HOME/.cache}/klein-ui/usr/bin"
for tool in bwrap Xvfb xvfb-run xauth; do
  command -v "$tool" >/dev/null || { echo "Missing $tool (see test/ui/README.md)" >&2; exit 1; }
done
captures=
scratch=$(mktemp -d /tmp/klein-ui.XXXXXXXX)
cleanup() {
  if [[ -n ${captures:-} ]]; then
    cp "$scratch"/shots/*.png "$captures/" 2>/dev/null || true
    [[ ! -d "$scratch/shots/film" ]] || cp -r "$scratch/shots/film" "$captures/"
  fi
  rm -rf "$scratch"
}
trap cleanup EXIT
if [[ ${UI_CAPTURE:-0} == 1 ]]; then
  captures=$(mktemp -d /tmp/klein-captures.XXXXXXXX)
  echo "Private screenshots in $captures"
fi
mkdir "$scratch/profile" "$scratch/shots"
if [[ ${UI_GALLERY:-0} == 1 ]]; then
  cp test/ui/gallery/probe.cjs "$scratch/"
  ln -s "$PWD/test" "$scratch/test"
elif [[ ${UI_ONBOARDING:-0} == 1 ]]; then
  echo '{"version":2,"projects":[],"chats":[],"layout":{"tabs":[]},"settings":{"theme":"light","generatedTitles":false,"notifications":false}}' > "$scratch/profile/workspace.json"
  cp test/ui/onboarding.cjs "$scratch/probe.cjs"
  cp test/ui/saved.cjs "$scratch/"
  node_modules/.bin/esbuild src/main/workspace-journal.ts --format=cjs --platform=node --log-level=warning --outfile="$scratch/journal.cjs"
else
  node test/ui/seed.mjs "${1:-test/ui/workspace.json}" "$scratch/profile/workspace.json"
  cp test/ui/probe.cjs "$scratch/"
fi
cp build.mjs package.json test/ui/axe.cjs "$scratch/"
ln -s "$PWD"/{node_modules,src,native,resources,skills,font} "$scratch/"
if [[ ${UI_GALLERY:-0} == 1 ]]; then
  (cd "$scratch" && node test/ui/gallery/build.mjs)
else
  (cd "$scratch" && node build.mjs)
fi
# No host display, session bus, network, writable checkout or provider home.
# Chromium runs inside this outer sandbox with its nested sandbox disabled.
timeout 120 bwrap --unshare-all --die-with-parent --clearenv \
  --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/bin /bin --symlink usr/lib /lib --ro-bind-try /lib64 /lib64 \
  --dev /dev --proc /proc --tmpfs /tmp --dir /tmp/.X11-unix --tmpfs /run --dir /var/lib/xkb --dir /home/test \
  --ro-bind "$repo" "$repo" --bind "$scratch" /work --chdir /work \
  --ro-bind "$(command -v Xvfb)" /tools/Xvfb --ro-bind "$(command -v xvfb-run)" /tools/xvfb-run \
  --setenv PATH /tools:/usr/bin --setenv HOME /home/test --setenv LANG C.UTF-8 --setenv UI_FILM "${UI_FILM:-0}" \
  xvfb-run -a -s '-extension GLX -screen 0 1920x1200x24' node_modules/electron/dist/electron --no-sandbox --disable-gpu --log-level=3 --user-data-dir=/work/profile probe.cjs
