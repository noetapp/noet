#!/usr/bin/env bash
# Stage the web bundle for a deploy — the ONE place the deploy scripts
# get their file list, script stamping and SW precache from
# (noet iOS plan §5.1; retires the "add it to VFILES in BOTH scripts" trap).
#
#   scripts/stage-bundle.sh <dest-dir> <build-id> [--sync-config <file>] [--allow-pre-idb]
#
# --sync-config <file> stages that file as the bundle's sync-config.js (a deploy target:
# your deployment's sync-config.js, your deployment's sync-config.js). Without it the bundle
# carries source-app/sync-config.js, the clean-install default (sync off, no work-copy rules).
#
# Reads source-app/bundle-files.txt ("<file>" or "<file> v"; v = stamped script):
#   - copies every listed file into <dest-dir>
#   - stamps each v-file's <script src> in Notes.dc.html and its sw.js precache
#     entry with ?v=<build-id>, and sets sw.js VERSION to <build-id>
#   - regenerates sw.js's ASSETS precache line from the list (every v-file not in
#     SHELL, plus icon.svg), so a new script can never be missing from the cache
#   - refuses: a <script src> or a local <link rel="stylesheet" href> in Notes.dc.html
#     that the list does not stamp, an incomplete stamp, or a test-only static token
#     in sync-config.js
set -euo pipefail
DEST="${1:?usage: stage-bundle.sh <dest-dir> <build-id> [--sync-config <file>] [--allow-pre-idb] [--work-copy]}"
BUILD="${2:?usage: stage-bundle.sh <dest-dir> <build-id> [--sync-config <file>] [--allow-pre-idb] [--work-copy]}"
shift 2
ALLOW_PRE_IDB=0; SYNC_CFG=""; WORK_COPY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --allow-pre-idb) ALLOW_PRE_IDB=1; shift ;;
    --sync-config) SYNC_CFG="${2:?--sync-config needs a file}"; shift 2 ;;
    --work-copy) WORK_COPY=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -z "$SYNC_CFG" ] || [ -f "$SYNC_CFG" ] || { echo "REFUSING: --sync-config file not found: $SYNC_CFG" >&2; exit 1; }
# --work-copy (the work host bundle): the sync config must make this copy a work copy AND route AI through
# the island relay. Without workCopy the browser would offer personal sign-in and a direct AI route.
if [ "$WORK_COPY" = 1 ]; then
  [ -n "$SYNC_CFG" ] || { echo "REFUSING: --work-copy needs --sync-config (a work bundle must name its sync config)" >&2; exit 1; }
  NOET_SYNC_CFG="$SYNC_CFG" node -e '
    const vm = require("vm"), fs = require("fs");
    const w = { location: { hostname: "noet.online", origin: "https://noet.online", protocol: "https:" } };
    vm.runInNewContext(fs.readFileSync(process.env.NOET_SYNC_CFG, "utf8"), { window: w, location: w.location });
    const c = w.__NOET_SYNC_CONFIG || {};
    const ok = c.workCopy === true && typeof c.aiRelayUrl === "string" && /^https:\/\/[^\s/]+\//.test(c.aiRelayUrl);
    process.exit(ok ? 0 : 1);
  ' || { echo "REFUSING: $SYNC_CFG must set workCopy: true and an https aiRelayUrl; this work bundle would otherwise route AI direct or offer personal sign-in" >&2; exit 1; }
fi
BASE="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$BASE/source-app"
LIST="$SRC/bundle-files.txt"
[ -f "$LIST" ] || { echo "missing $LIST" >&2; exit 1; }
mkdir -p "$DEST"

FILES=(); VFILES=()
while read -r f flag; do
  case "$f" in ''|\#*) continue ;; esac
  [ -f "$SRC/$f" ] || { echo "bundle-files.txt lists missing file: $f" >&2; exit 1; }
  cp "$SRC/$f" "$DEST/$f"
  FILES+=("$f")
  [ "${flag:-}" = v ] && VFILES+=("$f")
done < "$LIST"

# a deploy target replaces the clean-install sync-config.js (it must be stamped like any other v-file)
if [ -n "$SYNC_CFG" ]; then
  cp "$SYNC_CFG" "$DEST/sync-config.js"
  echo "sync-config: $(basename "$SYNC_CFG")"
fi

# an official build (NOET_REPORT_* set by the deploy) gets the report intake settings; any other sends nothing
if [ -n "${NOET_REPORT_ENDPOINT:-}" ]; then node "$BASE/scripts/report-config.mjs" "$DEST/noet-report-config.js"; fi

# pre-IndexedDB guard (storage plan §2.8): a browser that moved its library into
# IndexedDB has NO localStorage copy left. An older build would boot it as a fresh
# install with seed notes n1..n5 — which push to server on sign-in. Refuse a bundle
# whose store predates the move unless explicitly overridden.
if ! grep -q 'NOET_STORE_IDB_V1' "$DEST/noet-platform.js"; then
  if [ "$ALLOW_PRE_IDB" = 1 ]; then echo "WARNING: staging a pre-IndexedDB build (--allow-pre-idb)" >&2
  else echo "REFUSING: noet-platform.js lacks NOET_STORE_IDB_V1 — a pre-IndexedDB build would boot migrated browsers empty and seed n1..n5 (pass --allow-pre-idb to override)" >&2; exit 1; fi
fi

# test-only auth must never ship: sync-config.js may not carry a static token
if grep -Eq 'testToken[[:space:]]*:' "$DEST/sync-config.js"; then
  echo "REFUSING: sync-config.js contains a testToken (test-only static auth)" >&2; exit 1
fi

# one newline-separated copy for the membership checks below: grep -q in a pipeline exits on its
# first match, and under pipefail the printf that feeds it then fails (SIGPIPE), a false refusal
VLIST=$(printf '%s\n' "${VFILES[@]}")
# every <script src="./x.js"> in Notes.dc.html must be a stamped bundle file
for s in $(grep -oE '<script src="\./[^"?]+"' "$DEST/Notes.dc.html" | sed -E 's/.*"\.\/([^"]+)"/\1/'); do
  grep -qx "$s" <<<"$VLIST" || { echo "Notes.dc.html loads $s but bundle-files.txt does not stamp it" >&2; exit 1; }
done

# ...and so must every LOCAL stylesheet: a <link rel="stylesheet"> the list does not stamp
# would ship unstamped and un-precached (the 2026-09-15 mixed-build incident, for CSS).
# Remote sheets (https://, //host — the Google Fonts link) are not bundle files and pass.
# A local href must be written "./name.css" with no query: that is the only spelling the
# stamping below rewrites.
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
  grep -qxF "$s" <<<"$VLIST" || { echo "REFUSING: Notes.dc.html links stylesheet $s but bundle-files.txt does not stamp it (add \"$s v\" to source-app/bundle-files.txt)" >&2; exit 1; }
  CSSLINKS+=("$s")
done < <(tr '\n' ' ' < "$DEST/Notes.dc.html" | grep -oiE '<link[^>]*>' || true)

# SW precache: ASSETS = every v-file the SHELL line does not already hold, + icon.svg
SHELL_LINE=$(grep -E '^const SHELL = ' "$DEST/sw.js")
ASSETS="'./icon.svg'"
for f in "${VFILES[@]}"; do
  case "$SHELL_LINE" in *"'./$f'"*) ;; *) ASSETS="$ASSETS, './$f'" ;; esac
done
sed -i '' "s|^const ASSETS = \[.*\];|const ASSETS = [$ASSETS];|" "$DEST/sw.js"

for f in "${VFILES[@]}"; do
  sed -i '' "s|src=\"./$f\"|src=\"./$f?v=$BUILD\"|g" "$DEST/Notes.dc.html"
  sed -i '' "s|href=\"./$f\"|href=\"./$f?v=$BUILD\"|g" "$DEST/Notes.dc.html"   # stylesheets
  sed -i '' "s|'./$f'|'./$f?v=$BUILD'|g" "$DEST/sw.js"
done
sed -i '' "s|^const VERSION = '[^']*';|const VERSION = '$BUILD';|" "$DEST/sw.js"

# stamping is load-bearing: refuse an unstamped (mixable) bundle
N=$(grep -c "?v=$BUILD" "$DEST/Notes.dc.html" || true)
[ "$N" -ge "${#VFILES[@]}" ] || { echo "version stamping failed: $N/${#VFILES[@]} tags in Notes.dc.html" >&2; exit 1; }
for s in ${CSSLINKS[@]+"${CSSLINKS[@]}"}; do
  grep -qF "href=\"./$s?v=$BUILD\"" "$DEST/Notes.dc.html" || { echo "stylesheet $s was not version-stamped in Notes.dc.html" >&2; exit 1; }
done
grep -q "const VERSION = '$BUILD';" "$DEST/sw.js" || { echo "sw.js VERSION stamp failed" >&2; exit 1; }
for f in "${VFILES[@]}"; do
  grep -q "'./$f?v=$BUILD'" "$DEST/sw.js" || { echo "sw.js does not precache $f" >&2; exit 1; }
done
printf '%s\n' "${FILES[@]}" > "$DEST/.bundle-files"
echo "staged ${#FILES[@]} files (${#VFILES[@]} stamped) build=$BUILD"
