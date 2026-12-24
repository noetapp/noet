#!/bin/sh
# Bundle the MCP server into one self-contained file: dist/noet-mcp.cjs
# (@modelcontextprotocol/sdk and zod included, nothing to npm-install at the
# destination). Runs on a build machine with registry access (devbox); the work Mac
# only receives the output. Needs: bun.
set -eu
cd "$(dirname "$0")"
command -v bun >/dev/null 2>&1 || { echo "build.sh: bun not found" >&2; exit 1; }
if [ ! -d node_modules/@modelcontextprotocol/sdk ] || [ ! -d node_modules/zod ]; then
  bun install
fi
mkdir -p dist
bun build index.js --target node --format cjs --outfile dist/noet-mcp.cjs
echo "built $(pwd)/dist/noet-mcp.cjs ($(wc -c < dist/noet-mcp.cjs | tr -d ' ') bytes)"
