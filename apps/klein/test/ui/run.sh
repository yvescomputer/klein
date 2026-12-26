#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
repo=$(realpath ../..)
# An extracted Xvfb package can live here on hosts without a system install.
export PATH="$PATH:${XDG_CACHE_HOME:-$HOME/.cache}/klein-ui/usr/bin"
for tool in bwrap Xvfb xvfb-run xauth; do
  command -v "$tool" >/dev/null || { echo "Missing $tool (see test/ui/README.md)" >&2; exit 1; }
done
root=$(mktemp -d /tmp/klein-ui.XXXXXXXX)
trap 'rm -rf "$root"' EXIT
workspace=${1:-test/ui/workspace.json}
if [[ $workspace == --suite ]]; then
  workspace=${2:-test/ui/workspace.json}
  scenarios=(onboarding light dark)
elif [[ ${UI_GALLERY:-0} == 1 ]]; then
  scenarios=(gallery)
elif [[ ${UI_ONBOARDING:-0} == 1 ]]; then
  scenarios=(onboarding)
else
  scenarios=(workspace)
fi

# Only the read-only bundle is shared. Each run gets a fresh sandbox and profile.
bundle=()
if [[ ${scenarios[0]} != gallery ]]; then
  cp build.mjs package.json "$root/"
  ln -s "$PWD"/{node_modules,src,native,resources,skills,font} "$root/"
  (cd "$root" && node build.mjs)
  bundle=(--ro-bind "$root/dist" /work/dist)
fi

for scenario in "${scenarios[@]}"; do
  echo "UI check — $scenario"
  scratch="$root/$scenario"
  mkdir -p "$scratch"/{profile,shots,dist}
  cp package.json test/ui/axe.cjs "$scratch/"
  ln -s "$PWD"/{node_modules,src,native,resources,skills,font} "$scratch/"
  mounts=("${bundle[@]}")
  if [[ ${UI_CAPTURE:-0} == 1 ]]; then
    captures=$(mktemp -d /tmp/klein-captures.XXXXXXXX)
    echo "Private screenshots in $captures"
    # Keep captures on failure too.
    mounts+=(--bind "$captures" /work/shots)
  fi
  if [[ $scenario == gallery ]]; then
    cp test/ui/gallery/probe.cjs "$scratch/"
    ln -s "$PWD/test" "$scratch/test"
    (cd "$scratch" && node test/ui/gallery/build.mjs)
  elif [[ $scenario == onboarding ]]; then
    echo '{"version":2,"projects":[],"chats":[],"layout":{"tabs":[]},"settings":{"theme":"light","generatedTitles":false,"notifications":false}}' > "$scratch/profile/workspace.json"
    cp test/ui/onboarding.cjs "$scratch/probe.cjs"
    cp test/ui/saved.cjs "$scratch/"
    node_modules/.bin/esbuild src/main/workspace-journal.ts --format=cjs --platform=node --log-level=warning --outfile="$scratch/journal.cjs"
  else
    if [[ $scenario != workspace ]]; then export UI_THEME=$scenario; fi
    node test/ui/seed.mjs "$workspace" "$scratch/profile/workspace.json"
    cp test/ui/probe.cjs "$scratch/"
  fi
  # No host display, session bus, network, writable checkout or provider home.
  # Chromium runs inside this outer sandbox with its nested sandbox disabled.
  timeout 120 bwrap --unshare-all --die-with-parent --clearenv \
    --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/bin /bin --symlink usr/lib /lib --ro-bind-try /lib64 /lib64 \
    --dev /dev --proc /proc --tmpfs /tmp --dir /tmp/.X11-unix --tmpfs /run --dir /var/lib/xkb --dir /home/test \
    --ro-bind "$repo" "$repo" --bind "$scratch" /work "${mounts[@]}" --chdir /work \
    --ro-bind "$(command -v Xvfb)" /tools/Xvfb --ro-bind "$(command -v xvfb-run)" /tools/xvfb-run \
    --setenv PATH /tools:/usr/bin --setenv HOME /home/test --setenv LANG C.UTF-8 \
    xvfb-run -a -s '-extension GLX -screen 0 1920x1200x24' node_modules/electron/dist/electron --no-sandbox --disable-gpu --log-level=3 --user-data-dir=/work/profile probe.cjs
done
