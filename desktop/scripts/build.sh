#!/usr/bin/env bash
# Build the unsigned desktop app on this machine. Installers land in desktop/dist/.
#   desktop/scripts/build.sh            Mac: universal .dmg    Linux: .AppImage and .deb
#   desktop/scripts/build.sh windows    Windows x64 setup .exe, cross-built from Linux
#   desktop/scripts/build.sh test       Rust unit tests
# Needs cargo, node, npm and python3. release.sh builds every platform; for Linux and Windows
# it runs this script inside linux.Dockerfile.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d /opt/homebrew/opt/rustup/bin ] && PATH="/opt/homebrew/opt/rustup/bin:$PATH"
[ -d "$HOME/.cargo/bin" ] && PATH="$PATH:$HOME/.cargo/bin"
node scripts/stage-web.mjs
if [ "${1:-}" = test ]; then
  cargo test --manifest-path src-tauri/Cargo.toml
  exit
fi

# The version is the newest release in the changelog, the same one "What's new" shows.
VERSION="$(python3 -c 'import json;print(json.load(open("../source-app/changelog.json"))["releases"][0]["version"])')"
# A second release in a day is YYYY.MM.DD.2, which is not a valid app version: the app gets
# YYYY.MM.DD+2, file names keep the changelog's form.
APP_VERSION="$(printf '%s' "$VERSION" | sed -E 's/^([0-9]+\.[0-9]+\.[0-9]+)\./\1+/')"
TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/src-tauri/target}"
# The Tauri CLI is the exact version in package-lock.json, checked against its hashes.
npm ci --ignore-scripts --no-audit --no-fund
TAURI=(./node_modules/.bin/tauri build --config "{\"version\":\"$APP_VERSION\"}")
mkdir -p dist

if [ "${1:-}" = windows ]; then
  TRIPLE=x86_64-pc-windows-msvc
  rm -rf "$TARGET_DIR/$TRIPLE/release/bundle"
  "${TAURI[@]}" --runner cargo-xwin --target "$TRIPLE" --bundles nsis
  cp "$TARGET_DIR/$TRIPLE"/release/bundle/nsis/*.exe "dist/noet_${VERSION}_x64-setup.exe"
elif [ "$(uname)" = Darwin ]; then
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
  TRIPLE=universal-apple-darwin
  rm -rf "$TARGET_DIR/$TRIPLE/release/bundle"
  # CI=true: skip the Finder window styling, which needs a logged-in desktop.
  CI=true "${TAURI[@]}" --target "$TRIPLE" --bundles dmg
  cp "$TARGET_DIR/$TRIPLE"/release/bundle/dmg/*.dmg "dist/noet_${VERSION}_universal.dmg"
else
  rm -rf "$TARGET_DIR/release/bundle"
  "${TAURI[@]}" --bundles appimage,deb
  ARCH="$(dpkg --print-architecture)"
  cp "$TARGET_DIR"/release/bundle/appimage/*.AppImage "dist/noet_${VERSION}_${ARCH}.AppImage"
  cp "$TARGET_DIR"/release/bundle/deb/*.deb "dist/noet_${VERSION}_${ARCH}.deb"
fi
ls -l dist
