#!/usr/bin/env bash
# Build a nightly DMG of this checkout for this Mac only. It is signed when the
# keychain has a Developer ID, but never notarized or uploaded.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Darwin ]] || { echo "Run this on a Mac" >&2; exit 1; }

# Reuse the newest nightly's version, so the next published one still updates it.
# Klein turns updates off for any other version format.
tag=$(git tag --list 'v*-next.*' --sort=-v:refname | head -n 1)
version=${tag#v}
version=${version:-$(node -p 'require("./apps/klein/package.json").version')-next.0}

pnpm --filter klein build
# shellcheck disable=SC2016 # electron-builder expands the artifact template
pnpm --filter klein exec electron-builder --mac dmg --publish never \
  -c.extends=./build/nightly.cjs -c.mac.notarize=false \
  -c.extraMetadata.version="$version" -c.publish.channel=next \
  '-c.artifactName=Klein-${version}-${os}-${arch}-local.${ext}'
echo "Built $(ls -t "$PWD"/apps/klein/release/*-local.dmg | head -n 1)"
