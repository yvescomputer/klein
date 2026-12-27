#!/usr/bin/env bash
# Check the actual packaged application in a disposable network and filesystem.
set -euo pipefail
export PATH="$PATH:${XDG_CACHE_HOME:-$HOME/.cache}/klein-ui/usr/bin"
bundle=$(realpath "${1:-release/linux-unpacked}")
test -x "$bundle/klein"
scratch=$(mktemp -d /tmp/klein-privacy.XXXXXXXX)
trap 'rm -rf "$scratch"' EXIT
cp "$(dirname "$0")/privacy.cjs" "$scratch/check.cjs"
cd "$scratch"
printf '127.0.0.1 localhost ph.yves.computer\n' > hosts
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -addext 'subjectAltName=DNS:ph.yves.computer' \
  -keyout key -out cert >/dev/null 2>&1
mkdir profile
# Port 443 belongs to this private user and network namespace. The test has
# no route to the internet, host workspace, desktop, secrets or user profile.
for mode in enabled first disabled restored override internal; do
  mkdir "$mode"
  timeout 20 bwrap --unshare-all --uid 0 --gid 0 --cap-add CAP_NET_BIND_SERVICE --die-with-parent --clearenv \
    --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/bin /bin --symlink usr/lib /lib --ro-bind-try /lib64 /lib64 \
    --dev /dev --proc /proc --tmpfs /tmp --dir /tmp/.X11-unix --tmpfs /run --dir /var/lib/xkb --dir /home/test \
    --ro-bind "$bundle" /app --ro-bind "$scratch" /work --bind "$scratch/$mode" /work/profile --ro-bind "$scratch/hosts" /etc/hosts --chdir /work \
    --ro-bind "$(command -v Xvfb)" /tools/Xvfb --ro-bind "$(command -v xvfb-run)" /tools/xvfb-run \
    --setenv PATH /tools:/usr/bin --setenv HOME /home/test --setenv LANG C.UTF-8 --setenv NODE_EXTRA_CA_CERTS /work/cert \
    xvfb-run -a -s '-extension GLX -screen 0 1280x900x24' node check.cjs "$mode"
done
