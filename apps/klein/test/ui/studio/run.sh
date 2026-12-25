#!/usr/bin/env bash
# Screenshots Klein, offline and out of sight.
#   test/ui/studio/run.sh <scenario.cjs> <out-dir>
# DATA=real (default) opens a private snapshot of a profile; DATA=fixture the synthetic workspace.
# GL=1 draws WebGL in software, for the line behind a new chat.
# THEME=dark|light, SIZE=1440x900, SCALE=2, PROFILE_PATCH='{"colorTheme":"catppuccin"}' (settings).
set -euo pipefail
scenario=$(realpath "$1"); mkdir -p "$2"; out=$(realpath "$2")
cd "$(dirname "$0")/../../.."
repo=$(realpath ../..) cache=${XDG_CACHE_HOME:-$HOME/.cache}
export PATH="$PATH:$cache/klein-ui/usr/bin"
mkdir -p "$cache/klein-redesign/runs"; run=$(mktemp -d "$cache/klein-redesign/runs/run.XXXXXX")
trap 'rm -rf "$run"' EXIT
mkdir "$run/profile"
if [[ ${DATA:-real} == real ]]; then cp --reflink=auto -r "$cache/klein-redesign/snapshot/." "$run/profile/"
else echo '{"version":2,"projects":[],"chats":[],"layout":{"tabs":[]},"settings":{"onboarded":true,"telemetryEnabled":false,"notifications":false}}' > "$run/profile/workspace.json"; fi
THEME=${THEME:-dark} PROFILE_PATCH=${PROFILE_PATCH:-} node -e '
  const fs=require("fs"),f=process.argv[1],d=JSON.parse(fs.readFileSync(f));
  Object.assign(d.settings,{theme:process.env.THEME},JSON.parse(process.env.PROFILE_PATCH||"{}"));fs.writeFileSync(f,JSON.stringify(d))' "$run/profile/workspace.json"
echo "{\"part\":\"${TOUR_PART:-chat}\"}" > "$run/tour-part.json"
cp test/ui/studio/driver.cjs test/ui/axe.cjs build.mjs package.json "$run/"; cp "$scenario" "$run/scenario.cjs"
ln -s "$PWD"/{node_modules,src,native,resources,skills,font} "$run/"
(cd "$run" && node "$OLDPWD/test/ui/studio/build.mjs" "$repo/apps/klein/dist")
# At most five of these windows at once on this machine, however many callers there are.
mkdir -p "$cache/klein-redesign/slots"
until for slot in 1 2 3 4 5; do exec 9> "$cache/klein-redesign/slots/$slot"; flock -n 9 && break; false; done; do sleep 0.3; done
IFS=x read -r w h <<< "${SIZE:-1440x900}"; scale=${SCALE:-2}
nice -n 12 timeout "${TIMEOUT:-100}" bwrap --unshare-all --die-with-parent --clearenv \
  --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/bin /bin --symlink usr/lib /lib --ro-bind-try /lib64 /lib64 \
  --dev /dev --proc /proc --tmpfs /tmp --dir /tmp/.X11-unix --tmpfs /run --dir /var/lib/xkb --dir /home/test \
  --ro-bind "$repo" "$repo" --bind "$run" /work --bind "$out" /shots --chdir /work \
  --ro-bind "$(command -v Xvfb)" /tools/Xvfb --ro-bind "$(command -v xvfb-run)" /tools/xvfb-run \
  --setenv PATH /tools:/usr/bin --setenv HOME /home/test --setenv LANG C.UTF-8 --setenv STUDIO_W "$w" --setenv STUDIO_H "$h" \
  ${DEMO:+--setenv DEMO_PANEL "$DEMO"} $([[ ${DATA:-real} == fixture ]] && echo --setenv DEMO_FIXTURE 1) \
  xvfb-run -a -s "-extension GLX -screen 0 $((w*scale))x$((h*scale))x24" node_modules/electron/dist/electron --no-sandbox --disable-gpu $([[ ${GL:-} == 1 ]] && echo --enable-unsafe-swiftshader) --log-level=3 \
  --force-device-scale-factor="$scale" --user-data-dir=/work/profile driver.cjs 2> >(grep -v "dbus\|Gtk\|ERROR:\|libva\|vaInit" >&2 || true)
