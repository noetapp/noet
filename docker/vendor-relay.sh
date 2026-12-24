#!/usr/bin/env bash
# Refresh the pinned copy of the devsync relay from a devsync checkout. The copy is never edited here.
#   docker/vendor-relay.sh [path-to-devsync] [git-ref]     defaults: ../devsync  HEAD
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${1:-$ROOT/../devsync}"
REF="${2:-HEAD}"
OUT="$ROOT/docker/vendor/devsync"
git -C "$SRC" rev-parse --verify -q "$REF^{commit}" >/dev/null || { echo "no devsync commit '$REF' in $SRC" >&2; exit 1; }
git -C "$SRC" show "$REF:php/relay.php" > "$OUT/relay.php"
git -C "$SRC" show "$REF:LICENSE" > "$OUT/LICENSE"
git -C "$SRC" rev-parse "$REF" > "$OUT/COMMIT"
(cd "$OUT" && shasum -a 256 relay.php > relay.php.sha256)
echo "vendored devsync relay at $(cut -c1-9 "$OUT/COMMIT")"
