#!/usr/bin/env bash
# Build Klein for this computer and install it over the current one: the pacman
# package on Arch Linux, Klein.app on macOS.
#
#   ./build.sh               the latest origin/main
#   ./build.sh <ref>         a branch (origin/<ref> when it's there), tag or commit
#   ./build.sh --build-only  build, then print the install command instead of running it
#
# The build runs in its own worktree (../klein-wt/release next to the main
# checkout, or $KLEIN_RELEASE_DIR), never in the checkout this runs from: a
# stale or half-edited checkout would ship old code and uncommitted work.
#
# On macOS the app goes to /Applications, or $KLEIN_APP_DIR, and the one it
# replaces goes to the Trash. Quit Klein first.
set -euo pipefail

install=1
ref=""
for arg in "$@"; do
  case "$arg" in
    --build-only) install=0 ;;
    -h | --help)
      sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    -*)
      echo "build.sh: unknown option $arg" >&2
      exit 2
      ;;
    *)
      if [ -n "$ref" ]; then
        echo "build.sh: give one ref at most" >&2
        exit 2
      fi
      ref="$arg"
      ;;
  esac
done

case "$(uname -s)" in
  Darwin) mac=1 ;;
  Linux) mac=0 ;;
  *)
    echo "build.sh: only Arch Linux and macOS are supported" >&2
    exit 1
    ;;
esac

if [ "$mac" = 1 ]; then
  app_dir=${KLEIN_APP_DIR:-/Applications}
  if [ "$install" = 1 ]; then
    mkdir -p "$app_dir"
    # Absolute, since the build changes directory and ps lists full paths.
    app_dir=$(cd "$app_dir" && pwd -P)
  fi
  app="$app_dir/Klein.app"
fi

# Replacing the bundle under a running Klein would break the windows it has open.
require_klein_quit() {
  if ps -axo comm= | grep -Fx "$app/Contents/MacOS/Klein" >/dev/null; then
    echo "build.sh: Klein is running from $app; quit it, then run this again" >&2
    exit 1
  fi
}

# macOS before 15 has no trash command.
to_trash() {
  if command -v trash >/dev/null; then
    trash "$1"
  else
    mv "$1" "$HOME/.Trash/Klein $(date +%Y-%m-%d-%H%M%S).app"
  fi
}

if [ "$mac" = 1 ] && [ "$install" = 1 ]; then
  require_klein_quit
fi

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
# The main checkout, whichever worktree this runs from.
main_repo=$(dirname "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)")
dir=${KLEIN_RELEASE_DIR:-$(dirname "$main_repo")/klein-wt/release}

echo "==> Fetching origin"
git -C "$repo" fetch --quiet origin

if [ -z "$ref" ]; then
  target=origin/main
elif git -C "$repo" rev-parse --verify --quiet "origin/$ref^{commit}" >/dev/null; then
  target="origin/$ref"
else
  target="$ref"
fi
commit=$(git -C "$repo" rev-parse --verify "$target^{commit}")

if [ ! -e "$dir/.git" ]; then
  echo "==> Creating the build worktree at $dir"
  git -C "$repo" worktree add --detach "$dir" "$commit"
elif [ -n "$(git -C "$dir" status --porcelain --untracked-files=no)" ]; then
  echo "build.sh: $dir has uncommitted changes; commit or discard them first" >&2
  exit 1
else
  git -C "$dir" checkout --quiet --detach "$commit"
fi
echo "==> Building $target: $(git -C "$dir" log -1 --format='%h %s')"

cd "$dir"
pnpm install --frozen-lockfile

if [ "$mac" = 1 ]; then
  rm -f apps/klein/release/*.dmg
  pnpm --filter klein run dist:mac
  if [ "$install" = 0 ]; then
    dmg=$(ls -t "$dir"/apps/klein/release/*.dmg | head -n 1)
    echo "Built $dmg. Install it with:"
    echo "  open \"$dmg\""
    exit 0
  fi

  # electron-builder's folder for this Mac's architecture.
  case "$(node -p process.arch)" in
    arm64) built="$dir/apps/klein/release/mac-arm64/Klein.app" ;;
    *) built="$dir/apps/klein/release/mac/Klein.app" ;;
  esac
  echo "==> Installing $app"
  # Copy beside the installed app first, so a failed copy leaves that one alone.
  staged=$(mktemp -d "$app_dir/.klein-install.XXXXXX")
  cleanup() {
    if [ -e "$staged/Klein.app" ]; then to_trash "$staged/Klein.app"; fi
    rmdir "$staged"
  }
  trap cleanup EXIT
  ditto "$built" "$staged/Klein.app"
  require_klein_quit
  if [ -e "$app" ]; then to_trash "$app"; fi
  mv "$staged/Klein.app" "$app"
  echo "Installed $app."
  exit 0
fi

rm -f apps/klein/release/*.pacman
pnpm --filter klein run dist:pacman
pkg=$(ls -t "$dir"/apps/klein/release/*.pacman | head -n 1)

# /usr/bin/klein may predate the package that owns it now.
install_cmd=(sudo pacman -U --noconfirm --overwrite /usr/bin/klein "$pkg")
if [ "$install" = 1 ]; then
  echo "==> Installing $pkg"
  "${install_cmd[@]}"
  echo "Installed. Run klein --restart to switch builds while keeping threads running. Older builds without the session service need a normal restart once idle."
else
  echo "Built $pkg. Install it with:"
  echo "  ${install_cmd[*]}"
fi
