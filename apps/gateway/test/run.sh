#!/usr/bin/env bash
# Bundles each test file with esbuild and runs it on plain Node.
#
# Deliberately not Vitest/Jest: these are pure-logic tests over the parser,
# pricing and translation layers with no Workers runtime dependency, so a
# bundler plus Node is faster and adds no test-framework surface area.
set -euo pipefail

cd "$(dirname "$0")/../../.."

ESBUILD=$(find node_modules/.pnpm -path '*/esbuild/bin/esbuild' -type f | head -1)
if [[ -z "$ESBUILD" ]]; then
  echo "esbuild not found; run pnpm install" >&2
  exit 1
fi

OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

status=0
for test_file in apps/gateway/test/*.test.ts; do
  name=$(basename "$test_file" .test.ts)
  echo "=== $name ==="
  "$ESBUILD" "$test_file" --bundle --platform=node --format=esm \
    --outfile="$OUT/$name.mjs" --log-level=error
  node "$OUT/$name.mjs" || status=1
  echo
done

exit $status
