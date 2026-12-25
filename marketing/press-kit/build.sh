#!/bin/sh
# Build only from public assets. Keep internal launch drafts out of the archive.
set -eu
cd "$(dirname "$0")/.."
temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT
zip -q -X "$temporary/klein.zip" brand/logo.svg brand/logo-square.svg brand/icon-1024.png art/hero.webp art/keycap.webp social/klein.jpg
zip -q -X -j "$temporary/klein.zip" press-kit/README.md
unzip -tq "$temporary/klein.zip"
mv "$temporary/klein.zip" press-kit/klein.zip
