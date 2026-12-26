#!/usr/bin/env bash
# Package a checked-out release tag or a pinned nightly commit. No uploads.
set -euo pipefail
cd "$(dirname "$0")/.."
tag=${1:?Expected release tag}
channel=$(node scripts/release.mjs check "$tag")
if [[ -e release || -e apps/klein/release || -e apps/klein/dist ]]; then
  echo "Use a fresh worktree without release or desktop build outputs" >&2
  exit 1
fi

case "$(uname -s)" in
  Linux)
    platform=linux
    # The pacman hook repacks the archive after adding optional dependencies.
    args=(--linux --x64 -c.pacman.compression=zstd)
    ;;
  MINGW*|MSYS*)
    : "${CSC_LINK:?Missing Windows certificate}" "${CSC_KEY_PASSWORD:?Missing Windows certificate password}"
    platform=win
    args=(--win --x64 -c.forceCodeSigning=true)
    ;;
  Darwin)
    : "${CSC_LINK:?Missing Developer ID certificate}" "${CSC_KEY_PASSWORD:?Missing certificate password}"
    if [[ -n "${APPLE_API_KEY:-}" ]]; then
      : "${APPLE_API_KEY_ID:?Missing API key ID}" "${APPLE_API_ISSUER:?Missing API issuer}"
      test -s "$APPLE_API_KEY" || { echo "Missing notarization key file" >&2; exit 1; }
    else
      : "${APPLE_ID:?Missing notarization ID}" "${APPLE_APP_SPECIFIC_PASSWORD:?Missing notarization password}" "${APPLE_TEAM_ID:?Missing Apple team ID}"
    fi
    export KLEIN_MAC_ARCHS='arm64 x86_64'
    platform=mac
    args=(--mac --arm64 --x64 -c.forceCodeSigning=true)
    ;;
  *) echo "Unsupported platform" >&2; exit 1 ;;
esac

product=Klein
if [[ "$channel" == next ]]; then
  args+=(-c.extends=./build/nightly.cjs)
  product='Klein (Nightly)'
fi

pnpm --filter klein build
if [[ "$platform" == mac ]]; then
  archs=$(lipo -archs "apps/klein/dist/native/Klein Computer.app/Contents/MacOS/klein-computer-mac")
  [[ " $archs " == *" arm64 "* && " $archs " == *" x86_64 "* ]] || {
    echo "Incomplete Mac helper architectures: $archs" >&2
    exit 1
  }
fi
# shellcheck disable=SC2016 # electron-builder expands the artifact template
pnpm --filter klein exec electron-builder "${args[@]}" --publish never \
  -c.extraMetadata.version="${tag#v}" \
  -c.publish.channel="$channel" '-c.artifactName=Klein-${version}-${os}-${arch}.${ext}'
case "$platform" in
  linux)
    (
      cd apps/klein/release
      images=(./Klein-*.AppImage)
      "${images[0]}" --appimage-extract 'resources/*' >/dev/null
      test ! -e squashfs-root/resources/package-type
      test -x squashfs-root/resources/native/klein-input
      test -x squashfs-root/resources/native/klein-screen
      test -x squashfs-root/resources/native/klein-nnp
      grep -Fx "channel: $channel" squashfs-root/resources/app-update.yml
      bsdtar -xOf Klein-*.pacman '*/resources/package-type' | grep -Fx pacman
    )
    ;;
  win)
    # shellcheck disable=SC2016 # PowerShell program
    KLEIN_PRODUCT="$product" pwsh -NoProfile -Command '
      $files = Get-Item apps/klein/release/*.exe, "apps/klein/release/win-unpacked/$env:KLEIN_PRODUCT.exe" -ErrorAction Stop
      foreach ($file in $files) {
        if ((Get-AuthenticodeSignature $file.FullName).Status -ne "Valid") { throw "Invalid signature on $file" }
      }'
    ;;
  mac)
    for app in apps/klein/release/{mac,mac-arm64}/"$product.app"; do
      grep -Fx "channel: $channel" "$app/Contents/Resources/app-update.yml"
      codesign --verify --deep --strict "$app"
      xcrun stapler validate "$app"
      spctl --assess --type execute "$app"
    done
    ;;
esac
node scripts/release.mjs stage "$tag" "$platform"
