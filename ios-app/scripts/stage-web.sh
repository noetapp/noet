#!/usr/bin/env bash
# Stage the SHARED source-app bundle into ios-app/www (Capacitor webDir).
# No fork of app logic: files are copied verbatim from ../source-app per
# source-app/bundle-files.txt, then script tags get one per-build ?v= stamp
# (same mechanism as the deploy scripts).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$HERE/../source-app"
WWW="$HERE/www"
[ $# -eq 0 ] || { echo "unknown arg: $1" >&2; exit 2; }

LIST="$SRC/bundle-files.txt"
[ -f "$LIST" ] || { echo "missing $LIST" >&2; exit 1; }

rm -rf "$WWW"; mkdir -p "$WWW"
FILES=(); VFILES=()
while read -r f flag; do
  case "$f" in ''|\#*) continue ;; esac
  [ -f "$SRC/$f" ] || { echo "bundle-files.txt lists missing file: $f" >&2; exit 1; }
  cp "$SRC/$f" "$WWW/$f"
  FILES+=("$f")
  [ "${flag:-}" = v ] && VFILES+=("$f")
done < "$LIST"
# NOET_SYNC_CONFIG=<file> builds with that sync config; without it, source-app/sync-config.js (sync off)
[ -z "${NOET_SYNC_CONFIG:-}" ] || cp "$NOET_SYNC_CONFIG" "$WWW/sync-config.js"
# an official build (NOET_REPORT_* set) gets the report intake settings; any other sends nothing
if [ -n "${NOET_REPORT_ENDPOINT:-}" ]; then node "$HERE/../scripts/report-config.mjs" "$WWW/noet-report-config.js"; fi

# every <script src="./x.js"> in Notes.dc.html must be in the list (the VFILES trap)
for s in $(grep -oE '<script src="\./[^"?]+"' "$WWW/Notes.dc.html" | sed -E 's/.*"\.\/([^"]+)"/\1/'); do
  printf '%s\n' "${VFILES[@]}" | grep -qx "$s" || { echo "Notes.dc.html loads $s but bundle-files.txt does not stamp it" >&2; exit 1; }
done

# ...and so must every LOCAL stylesheet (same rule as scripts/stage-bundle.sh, Option D phase 8):
# a <link rel="stylesheet"> the list does not stamp would ship unstamped — in the app, a stale
# WKWebView cache could pair it with newer scripts. Remote sheets are not bundle files and pass.
# A local href must be written "./name.css" with no query: the only spelling the stamping rewrites.
CSSLINKS=()
while IFS= read -r tag; do
  case "$tag" in *stylesheet*) ;; *) continue ;; esac
  printf '%s' "$tag" | grep -Eiq "rel=[\"']?stylesheet" || continue
  href=$(printf '%s' "$tag" | sed -nE "s/.*[[:space:]]href=[\"']([^\"']*)[\"'].*/\1/p")
  [ -n "$href" ] || { echo "REFUSING: Notes.dc.html has a stylesheet <link> with no quoted href: $tag" >&2; exit 1; }
  case "$href" in http://*|https://*|//*|data:*) continue ;; esac
  case "$href" in
    ./*\?*|./*/*) echo "REFUSING: Notes.dc.html stylesheet href \"$href\" must be a plain \"./<file>\" (no query, no subdirectory) so it can be stamped" >&2; exit 1 ;;
    ./*) s="${href#./}" ;;
    *) echo "REFUSING: Notes.dc.html stylesheet href \"$href\" must be written \"./$href\" — the stamping only rewrites that form" >&2; exit 1 ;;
  esac
  printf '%s\n' "${VFILES[@]}" | grep -qxF "$s" || { echo "REFUSING: Notes.dc.html links stylesheet $s but bundle-files.txt does not stamp it (add \"$s v\" to source-app/bundle-files.txt)" >&2; exit 1; }
  CSSLINKS+=("$s")
done < <(tr '\n' ' ' < "$WWW/Notes.dc.html" | grep -oiE '<link[^>]*>' || true)

BUILD="noet-ios-$(date +%Y%m%d-%H%M%S)-$(git -C "$HERE" rev-parse --short HEAD 2>/dev/null || echo nogit)"
for f in "${VFILES[@]}"; do
  sed -i '' "s|src=\"./$f\"|src=\"./$f?v=$BUILD\"|g" "$WWW/Notes.dc.html"
  sed -i '' "s|href=\"./$f\"|href=\"./$f?v=$BUILD\"|g" "$WWW/Notes.dc.html"   # stylesheets
  sed -i '' "s|'./$f'|'./$f?v=$BUILD'|g" "$WWW/sw.js"
done
sed -i '' "s|^const VERSION = '[^']*';|const VERSION = '$BUILD';|" "$WWW/sw.js"
N=$(grep -c "?v=$BUILD" "$WWW/Notes.dc.html" || true)
[ "$N" -ge "${#VFILES[@]}" ] || { echo "version stamping failed: $N/${#VFILES[@]} tags" >&2; exit 1; }
for s in ${CSSLINKS[@]+"${CSSLINKS[@]}"}; do
  grep -qF "href=\"./$s?v=$BUILD\"" "$WWW/Notes.dc.html" || { echo "stylesheet $s was not version-stamped in Notes.dc.html" >&2; exit 1; }
done

# Capacitor loads index.html; the web copy's index.html is a redirect page. Serve the
# app directly as the entry (saves one navigation on cold boot; same bytes).
cp "$WWW/Notes.dc.html" "$WWW/index.html"
echo "staged ${#FILES[@]} files build=$BUILD -> $WWW"
