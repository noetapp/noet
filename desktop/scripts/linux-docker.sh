#!/usr/bin/env bash
# Run build.sh inside linux.Dockerfile. Needs an x86-64 Linux machine with Docker.
#   desktop/scripts/linux-docker.sh            .AppImage and .deb
#   desktop/scripts/linux-docker.sh windows    Windows setup .exe
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DOCKER=(docker)
docker info >/dev/null 2>&1 || DOCKER=(sudo -n docker)
# Compiled build scripts only run on the image that made them: one target volume per base.
BASE=ubuntu:22.04
[ "${1:-}" = windows ] && BASE=ubuntu:24.04
IMAGE="noet-desktop-build:${BASE#*:}"
"${DOCKER[@]}" build --build-arg BASE="$BASE" -t "$IMAGE" - < "$ROOT/desktop/scripts/linux.Dockerfile"
mkdir -p "$ROOT/desktop/dist"
# The source is mounted read-only and copied, so the container leaves nothing owned by root
# behind. Compiled crates stay in the named volume between runs.
"${DOCKER[@]}" run --rm \
  -v "$ROOT:/src:ro" -v "$ROOT/desktop/dist:/out" \
  -v "noet-desktop-target-${BASE#*:}:/cache/target" -v noet-desktop-registry:/opt/cargo/registry \
  -v noet-desktop-xwin:/root/.cache \
  -e CARGO_TARGET_DIR=/cache/target -e OWNER="$(id -u):$(id -g)" -e KIND="${1:-}" \
  -e NOET_REPORT_LOCAL="${NOET_REPORT_LOCAL:-}" \
  "$IMAGE" bash -euc '
    mkdir -p /build && cd /src
    tar --exclude=desktop/src-tauri/target --exclude=desktop/dist --exclude=desktop/node_modules -cf - source-app desktop scripts/report-config.mjs | tar -xf - -C /build
    /build/desktop/scripts/build.sh $KIND
    cp /build/desktop/dist/* /out/
    chown "$OWNER" /out/*'
