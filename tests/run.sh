#!/usr/bin/env bash
# Run the noet suites (node:test) against a real, throwaway service instance on
# the registered test port (tests/ports.json: noet.test_service /
# noet.test_netem_proxy; override with NOET_TEST_PORT / NOET_PROXY_PORT).
# Never touches server.
#
#   tests/run.sh                                   # all suites (service + config + engine + store + aiproxy + tools + theme + host + attsearch + transcripts + report + backup)
#   tests/run.sh tests/service/att-range.test.mjs  # one suite
#
# Files run one at a time (they share the port). The summary line
# "ℹ tests N" is the count to check — a runner that ran nothing still "passes".
# Every descendant (test files, spawned services, proxies) is killed on exit,
# interrupt or timeout, so an aborted run never leaves a listener on the port.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$#" -gt 0 ]; then files=("$@"); else files=(tests/service/*.test.mjs tests/config/*.test.mjs tests/engine/*.test.mjs tests/store/*.test.mjs tests/aiproxy/*.test.mjs tests/tools/*.test.mjs tests/theme/*.test.mjs tests/attsearch/*.test.mjs tests/transcripts/*.test.mjs tests/report/*.test.mjs tests/backup/*.test.mjs)
fi

kill_tree() {   # depth-first: children before parent
  local p c
  for p in "$@"; do
    for c in $(pgrep -P "$p" 2>/dev/null || true); do kill_tree "$c"; done
    kill -KILL "$p" 2>/dev/null || true
  done
}
node --test --test-concurrency=1 --test-timeout="${NOET_TEST_TIMEOUT:-180000}" --test-reporter=spec "${files[@]}" &
NODE_PID=$!
trap 'kill_tree "$NODE_PID"' EXIT
trap 'kill_tree "$NODE_PID"; exit 130' INT TERM HUP
wait "$NODE_PID"
