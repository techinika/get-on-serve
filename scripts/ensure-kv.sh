#!/usr/bin/env bash
# Resolves the CACHE KV namespace by NAME and writes its id into wrangler.toml.
#
# Wrangler has no "reference a KV namespace by name" option — `kv_namespaces`
# requires a literal `id`, and a missing one fails the deploy at the API call
# with `KV namespace 'REPLACE_WITH...' is not valid [code: 10042]`.
#
# Rather than make someone paste a 32-char hex id into a committed file, this
# looks the namespace up by title, creates it if absent, and patches the id in.
# Run it before deploying; it is idempotent and safe to run repeatedly.
#
# The namespace title follows wrangler's own convention, `<worker>-<binding>`,
# so a namespace created by `wrangler kv namespace create CACHE` is found here
# without any extra configuration.
#
# Usage:
#   scripts/ensure-kv.sh                # production
#   scripts/ensure-kv.sh --env staging  # staging
set -euo pipefail
cd "$(dirname "$0")/.."

TOML=apps/gateway/wrangler.toml
BINDING=CACHE

ENV_NAME=""
if [[ "${1:-}" == "--env" ]]; then ENV_NAME="${2:-staging}"; fi

WRANGLER=(pnpm --filter @serve/gateway exec wrangler)

WORKER=$(grep -m1 '^name *=' "$TOML" | sed -E 's/.*"(.*)".*/\1/')
if [[ -z "$WORKER" ]]; then
  echo "Could not read worker name from $TOML" >&2
  exit 1
fi

# wrangler names namespaces "<worker>-<binding>", and "<worker>-<env>-<binding>"
# when --env is used.
if [[ -n "$ENV_NAME" ]]; then
  TITLE="${WORKER}-${ENV_NAME}-${BINDING}"
else
  TITLE="${WORKER}-${BINDING}"
fi

echo "Looking for KV namespace titled '$TITLE'..."

lookup() {
  # `kv namespace list` prints a JSON array; pull the id whose title matches.
  "${WRANGLER[@]}" kv namespace list 2>/dev/null \
    | python3 -c '
import sys, json, re
raw = sys.stdin.read()
# Wrangler prefixes the JSON with banner lines, so start at the first bracket.
start = raw.find("[")
if start == -1:
    sys.exit(0)
try:
    for ns in json.loads(raw[start:]):
        if ns.get("title") == sys.argv[1]:
            print(ns["id"]); break
except Exception:
    pass
' "$TITLE"
}

ID="$(lookup || true)"

if [[ -z "$ID" ]]; then
  echo "  not found — creating it"
  if [[ -n "$ENV_NAME" ]]; then
    "${WRANGLER[@]}" kv namespace create "$BINDING" --env "$ENV_NAME" >/dev/null
  else
    "${WRANGLER[@]}" kv namespace create "$BINDING" --env= >/dev/null
  fi
  # Re-list rather than parse the creation output, which is decorated prose and
  # has changed format between wrangler versions.
  ID="$(lookup || true)"
fi

if [[ -z "$ID" ]]; then
  echo "Could not resolve or create the KV namespace." >&2
  echo "Check CLOUDFLARE_API_TOKEN has 'Workers KV Storage: Edit' permission." >&2
  exit 1
fi

echo "  id: $ID"

python3 - "$TOML" "$ENV_NAME" "$BINDING" "$ID" <<'PYEOF'
import re, sys

path, env_name, binding, new_id = sys.argv[1:5]
src = open(path).read()

# Target the right [[kv_namespaces]] block: the top-level one, or the
# [[env.<name>.kv_namespaces]] one. Matching on the section header avoids
# rewriting production's id when asked for staging.
header = rf"\[\[env\.{re.escape(env_name)}\.kv_namespaces\]\]" if env_name else r"\[\[kv_namespaces\]\]"
pattern = re.compile(
    rf"({header}\s*\nbinding = \"{re.escape(binding)}\"\s*\nid = \")([^\"]*)(\")"
)

if not pattern.search(src):
    print(f"  WARN: no matching kv_namespaces block for env='{env_name or 'production'}'")
    sys.exit(1)

current = pattern.search(src).group(2)
if current == new_id:
    print("  wrangler.toml already up to date")
    sys.exit(0)

open(path, "w").write(pattern.sub(rf"\g<1>{new_id}\g<3>", src, count=1))
print(f"  wrangler.toml updated ({current or 'empty'} -> {new_id})")
PYEOF
