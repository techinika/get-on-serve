#!/usr/bin/env bash
# Reports what the deployed Worker has configured, and what is still missing.
#
# Worth running after every deploy. A Worker with a missing secret does not fail
# at deploy time — it fails at the first request, with a 500 that looks like a
# code bug rather than a configuration gap.
#
# Usage: scripts/gateway-status.sh [--env staging]
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FLAG='--env='
[[ "${1:-}" == "--env" ]] && ENV_FLAG="--env ${2:-staging}"

WRANGLER=(pnpm --filter @serve/gateway exec wrangler)

echo "=== Secrets currently set on the Worker ==="
set +e
secrets=$("${WRANGLER[@]}" secret list $ENV_FLAG 2>/dev/null)
rc=$?
set -e
if [[ $rc -ne 0 ]]; then
  echo "  Could not list secrets. Is CLOUDFLARE_API_TOKEN set, and the Worker deployed?"
  echo
else
  echo "$secrets"
  echo
fi

echo "=== Required secrets ==="
# Derived from the Env interface in apps/gateway/src/env.ts. Anything marked
# optional there is still listed, with why it matters.
check() {
  local name="$1" need="$2" why="$3"
  if grep -q "\"$name\"" <<<"${secrets:-}"; then
    printf '  %-28s SET       %s\n' "$name" "$why"
  else
    printf '  %-28s %-9s %s\n' "$name" "$need" "$why"
  fi
}
check SUPABASE_URL              MISSING "auth, metering, catalog — nothing works without it"
check SUPABASE_SERVICE_ROLE_KEY MISSING "same; bypasses RLS to call the gw_* RPCs"
check AWS_ACCESS_KEY_ID         MISSING "signs Bedrock requests"
check AWS_SECRET_ACCESS_KEY     MISSING "signs Bedrock requests"
check INTERNAL_SECRET           "optional" "only the dashboard playground needs it"

echo
echo "=== Non-secret config (wrangler.toml) ==="
grep -E '^(name|AWS_REGION|ENVIRONMENT)' apps/gateway/wrangler.toml | sed 's/^/  /' | head -4
echo
echo "  KV namespace id:"
grep -A2 '\[\[kv_namespaces\]\]' apps/gateway/wrangler.toml | grep 'id =' | sed 's/^/    /'

if grep -q 'REPLACE_WITH_KV_NAMESPACE_ID' apps/gateway/wrangler.toml; then
  echo
  echo "  !! KV namespace id is still a placeholder. Create one and paste it in:"
  echo "       pnpm --filter @serve/gateway exec wrangler kv namespace create CACHE"
fi

echo
echo "=== Live health check ==="
URL="${GATEWAY_URL:-}"
if [[ -z "$URL" && -f .env ]]; then
  URL=$(grep -E '^NEXT_PUBLIC_GATEWAY_URL=' .env | head -1 | cut -d= -f2- | tr -d "\"'")
fi
if [[ -z "$URL" ]]; then
  echo "  Set GATEWAY_URL or NEXT_PUBLIC_GATEWAY_URL to probe the deployment."
else
  echo "  GET $URL/health"
  curl -sS --max-time 10 "$URL/health" 2>&1 | head -5 | sed 's/^/    /' || echo "    unreachable"
  echo
  echo "  GET $URL/v1/models  (public, no key required)"
  curl -sS --max-time 10 "$URL/v1/models" 2>/dev/null \
    | python3 -c 'import sys,json
try:
    d=json.load(sys.stdin)
    n=len(d.get("data",[]))
    print(f"    {n} models returned", "(DEGRADED: bundled fallback prices)" if d.get("warning") else "")
    for m in d.get("data", [])[:3]:
        p=m.get("aiaccess",{}).get("pricing_usd_per_1m",{})
        print(f"      {m[\"id\"]:<28} in=${p.get(\"input\")} out=${p.get(\"output\")}")
except Exception as e:
    print("    could not parse response:", e)' 2>/dev/null || echo "    unreachable"
fi
