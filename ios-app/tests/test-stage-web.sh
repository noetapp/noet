#!/usr/bin/env bash
# Checks for ios-app/scripts/stage-web.sh's bundle rules (Option D phase 8: the stylesheet rule
# scripts/stage-bundle.sh gained in track C). Everything runs on a TEMP COPY of ios-app/scripts,
# source-app, staging into that copy's www/: no simulator, no cap sync, the
# working tree is never edited.
#
#   ios-app/tests/test-stage-web.sh     (exit 0 = all cases as expected; prints "cases: N")
#
# Cases:
#   accept  the tree as it is (prod): every bundle-files.txt entry is staged, every script AND
#           both stylesheets (noet-desk.css, noet-compact.css) carry the one build stamp
#   refuse  a local <link rel="stylesheet"> that bundle-files.txt does not list
#   refuse  the same with the attributes in the other order (href before rel)
#   refuse  a listed stylesheet written without "./" (the stamping would skip it)
#   refuse  a stylesheet listed WITHOUT the "v" flag (copied but never stamped)
#   accept  a new stylesheet that IS listed with "v": staged and stamped
#   accept  a remote stylesheet (the Google Fonts link shape) is not a bundle file
# STAGER_FROM=<file> runs the cases against another stage-web.sh (e.g. the one before the
# stylesheet rule) to watch the refuse cases FAIL.
set -uo pipefail
IOS="$(cd "$(dirname "$0")/.." && pwd)"; BASE="$(cd "$IOS/.." && pwd)"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
EXPECTED_CASES=7
cases=0; bad=0

fresh() {
  rm -rf "$WORK/repo"; mkdir -p "$WORK/repo/ios-app"
  cp -R "$IOS/scripts" "$WORK/repo/ios-app/"
  cp -R "$BASE/source-app" "$WORK/repo/"
  if [ -n "${STAGER_FROM:-}" ]; then cp "$STAGER_FROM" "$WORK/repo/ios-app/scripts/stage-web.sh"; fi
  chmod +x "$WORK/repo/ios-app/scripts/stage-web.sh"
}
add_link() {   # insert a tag right after the existing compact stylesheet link
  python3 - "$WORK/repo/source-app/Notes.dc.html" "$1" <<'PY'
import sys
p, tag = sys.argv[1:3]
s = open(p).read()
a = '<link rel="stylesheet" href="./noet-compact.css">'
assert s.count(a) == 1, 'anchor not found: ' + a
open(p, 'w').write(s.replace(a, a + '\n' + tag, 1))
PY
}
stage() { "$WORK/repo/ios-app/scripts/stage-web.sh" "$@" >"$WORK/stdout" 2>"$WORK/stderr"; }
OUT="$WORK/repo/ios-app/www"
stamp() { sed -nE 's/.*build=([^ ]+) .*/\1/p' "$WORK/stdout"; }
expect_accept() {   # label [string the staged page must contain, with @B@ = the build id] [stage args...]
  local label="$1" want="${2:-}"; shift 2 || shift $#
  cases=$((cases+1))
  if stage "$@" && grep -q '^staged ' "$WORK/stdout"; then
    local B; B=$(stamp)
    if [ -z "$want" ] || grep -qF "${want//@B@/$B}" "$OUT/Notes.dc.html"; then echo "PASS  accept: $label — $(cat "$WORK/stdout" | tail -1)"; return 0; fi
    echo "FAIL  accept: $label — staged, but the page lacks ${want//@B@/$B}"; bad=$((bad+1)); return 1
  fi
  echo "FAIL  accept: $label — $(cat "$WORK/stderr" "$WORK/stdout" | head -2)"; bad=$((bad+1)); return 1
}
expect_refuse() {   # label text-the-message-must-contain
  cases=$((cases+1))
  if stage; then echo "FAIL  refuse: $1 — the stager ACCEPTED it"; bad=$((bad+1))
  elif grep -qF "$2" "$WORK/stderr"; then echo "PASS  refuse: $1 — $(head -1 "$WORK/stderr")"
  else echo "FAIL  refuse: $1 — refused, but not for this reason: $(head -1 "$WORK/stderr")"; bad=$((bad+1)); fi
}
whole_bundle() {   # every listed file staged; every local script/stylesheet tag carries THE build id
  local B; B=$(stamp)
  while read -r f flag; do
    case "$f" in ''|\#*) continue ;; esac
    [ -f "$OUT/$f" ] || { echo "FAIL  $1: $f is listed but not staged"; bad=$((bad+1)); }
  done < "$WORK/repo/source-app/bundle-files.txt"
  local tags; tags=$(grep -oE '(src|href)="\./[^"]+\.(js|css)[^"]*"' "$OUT/Notes.dc.html")
  local n; n=$(printf '%s\n' "$tags" | grep -c .)
  local odd; odd=$(printf '%s\n' "$tags" | grep -vF "?v=$B\"" || true)
  [ "$n" -ge 15 ] || { echo "FAIL  $1: only $n local script/stylesheet tags found"; bad=$((bad+1)); }
  [ -z "$odd" ] || { echo "FAIL  $1: tags without ?v=$B: $odd"; bad=$((bad+1)); }
  for css in noet-desk.css noet-compact.css; do
    grep -qF "href=\"./$css?v=$B\"" "$OUT/Notes.dc.html" || { echo "FAIL  $1: $css is not stamped"; bad=$((bad+1)); }
  done
  cmp -s "$OUT/Notes.dc.html" "$OUT/index.html" || { echo "FAIL  $1: index.html is not the staged page"; bad=$((bad+1)); }
  echo "      $1: $n local tags, all ?v=$B; $(grep -vcE '^\s*(#|$)' "$WORK/repo/source-app/bundle-files.txt") listed files staged"
}

fresh
expect_accept "the current tree (prod)" 'href="./noet-desk.css?v=@B@"' && whole_bundle prod

fresh; echo '/* x */' > "$WORK/repo/source-app/noet-probe.css"
add_link '<link rel="stylesheet" href="./noet-probe.css">'
expect_refuse "unlisted local stylesheet" 'links stylesheet noet-probe.css but bundle-files.txt does not stamp it'

fresh; echo '/* x */' > "$WORK/repo/source-app/noet-probe.css"
add_link '<link href="./noet-probe.css" rel="stylesheet">'
expect_refuse "unlisted local stylesheet, href before rel" 'links stylesheet noet-probe.css but bundle-files.txt does not stamp it'

fresh; echo '/* x */' > "$WORK/repo/source-app/noet-probe.css"; echo 'noet-probe.css v' >> "$WORK/repo/source-app/bundle-files.txt"
add_link '<link rel="stylesheet" href="noet-probe.css">'
expect_refuse "listed stylesheet written without ./" 'must be written "./noet-probe.css"'

fresh; echo '/* x */' > "$WORK/repo/source-app/noet-probe.css"; echo 'noet-probe.css' >> "$WORK/repo/source-app/bundle-files.txt"
add_link '<link rel="stylesheet" href="./noet-probe.css">'
expect_refuse "stylesheet listed without the v flag" 'links stylesheet noet-probe.css but bundle-files.txt does not stamp it'

fresh; echo '/* x */' > "$WORK/repo/source-app/noet-probe.css"; echo 'noet-probe.css v' >> "$WORK/repo/source-app/bundle-files.txt"
add_link '<link rel="stylesheet" href="./noet-probe.css">'
expect_accept "a new stylesheet listed with v" 'href="./noet-probe.css?v=@B@"'

fresh
add_link '<link href="https://fonts.example.invalid/css2?family=X" rel="stylesheet">'
expect_accept "a remote stylesheet is not a bundle file"

echo "cases: $cases (expected $EXPECTED_CASES), failed: $bad"
[ "$cases" -eq "$EXPECTED_CASES" ] && [ "$bad" -eq 0 ]
