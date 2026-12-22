#!/usr/bin/env bash
# Resolves the CACHE KV namespace by NAME and writes its id into wrangler.toml.
#
# Wrangler has no "reference a KV namespace by name" option — `kv_namespaces`
# requires a literal `id`, and a missing one fails the deploy at the API call
# with `KV namespace 'REPLACE_WITH...' is not valid [code: 10042]`.
#
# Rather than make someone paste a 32-char hex id into a committed file, this
# looks the namespace up by title, creates it if absent, and patches the id in.
# Idempotent and safe to re-run.
#
# TITLE MATCHING: wrangler has changed this convention across versions. v2/v3
# prefixed the worker name ("serve-gateway-CACHE"); v4 uses the binding name
# verbatim ("CACHE"). Assuming either one breaks on the other, so every known
# shape is tried, and a create that fails with "already exists" falls back to a
# re-list instead of aborting.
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

# Candidate titles, most specific first. Whichever exists wins.
if [[ -n "$ENV_NAME" ]]; then
  CANDIDATES=("${WORKER}-${ENV_NAME}-${BINDING}" "${BINDING}-${ENV_NAME}" "${WORKER}-${BINDING}" "${BINDING}")
else
  CANDIDATES=("${WORKER}-${BINDING}" "${BINDING}")
fi

echo "Looking for a KV namespace titled one of: ${CANDIDATES[*]}"

# Prints "<id>\t<title>" for the first candidate that exists.
lookup() {
  "${WRANGLER[@]}" kv namespace list 2>/dev/null \
    | python3 -c '
import sys, json
raw = sys.stdin.read()
# Wrangler prints banner lines before the JSON array.
start = raw.find("[")
if start == -1:
    sys.exit(0)
try:
    namespaces = json.loads(raw[start:])
except Exception:
    sys.exit(0)
by_title = {ns.get("title"): ns.get("id") for ns in namespaces}
for want in sys.argv[1:]:
    if want in by_title:
        print(f"{by_title[want]}\t{want}")
        break
' "${CANDIDATES[@]}"
}

found="$(lookup || true)"

if [[ -z "$found" ]]; then
  echo "  none found — creating '${BINDING}'"
  # A create can still race or collide with a namespace that the list call did
  # not surface, so a failure here is not fatal; we re-list and check.
  if [[ -n "$ENV_NAME" ]]; then
    "${WRANGLER[@]}" kv namespace create "$BINDING" --env "$ENV_NAME" >/dev/null 2>&1 || true
  else
    "${WRANGLER[@]}" kv namespace create "$BINDING" --env= >/dev/null 2>&1 || true
  fi
  found="$(lookup || true)"
fi

if [[ -z "$found" ]]; then
  echo >&2
  echo "Could not resolve or create a KV namespace." >&2
  echo >&2
  echo "Namespaces visible to this token:" >&2
  "${WRANGLER[@]}" kv namespace list 2>&1 | sed 's/^/  /' >&2
  echo >&2
  echo "Check CLOUDFLARE_API_TOKEN has 'Workers KV Storage: Edit'." >&2
  exit 1
fi

ID="${found%%$'\t'*}"
TITLE="${found##*$'\t'}"
echo "  matched '$TITLE' -> $ID"

python3 - "$TOML" "$ENV_NAME" "$BINDING" "$ID" <<'PYEOF'
import re, sys

path, env_name, binding, new_id = sys.argv[1:5]
src = open(path).read()

# Target the right [[kv_namespaces]] block: the top-level one, or the
# [[env.<name>.kv_namespaces]] one. Matching the section header prevents
# rewriting production's id when asked for staging.
header = rf"\[\[env\.{re.escape(env_name)}\.kv_namespaces\]\]" if env_name else r"\[\[kv_namespaces\]\]"
pattern = re.compile(
    rf"({header}\s*\nbinding = \"{re.escape(binding)}\"\s*\nid = \")([^\"]*)(\")"
)

match = pattern.search(src)
if not match:
    print(f"  WARN: no matching kv_namespaces block for env='{env_name or 'production'}'")
    sys.exit(1)

if match.group(2) == new_id:
    print("  wrangler.toml already up to date")
    sys.exit(0)

open(path, "w").write(pattern.sub(rf"\g<1>{new_id}\g<3>", src, count=1))
print(f"  wrangler.toml updated ({match.group(2) or 'empty'} -> {new_id})")
PYEOF
