#!/usr/bin/env bash
# Pushes production secrets to the Cloudflare Worker from the root .env.
#
# Secrets are never written into wrangler.toml — that file is committed. This
# reads .env and pipes each value into `wrangler secret put`, which stores them
# encrypted on Cloudflare's side.
#
# Usage: scripts/push-worker-secrets.sh [--env staging]
set -euo pipefail
cd "$(dirname "$0")/.."

# shellcheck source=scripts/lib/env.sh
source scripts/lib/env.sh
load_env .env

ENV_FLAG="${1:---env=}"
[[ "$ENV_FLAG" == "--env" ]] && ENV_FLAG="--env ${2:-staging}"

put() {
  local name="$1" value="$2"
  if [[ -z "$value" ]]; then
    echo "  SKIP  $name (empty in .env)"
    return
  fi
  printf '%s' "$value" | pnpm --filter @serve/gateway exec wrangler secret put "$name" $ENV_FLAG >/dev/null
  echo "  ok    $name"
}

echo "Pushing secrets to Cloudflare..."
put SUPABASE_URL              "${NEXT_PUBLIC_SUPABASE_URL:-}"
put SUPABASE_SERVICE_ROLE_KEY "${SUPABASE_SERVICE_ROLE_KEY:-}"
put AWS_ACCESS_KEY_ID         "${AWS_ACCESS_KEY_ID:-}"
put AWS_SECRET_ACCESS_KEY     "${AWS_SECRET_ACCESS_KEY:-}"
put INTERNAL_SECRET           "${GATEWAY_INTERNAL_SECRET:-}"

echo
echo "AWS_REGION is a plain var, not a secret — set it in wrangler.toml."
echo "Currently: ${AWS_REGION:-unset}"
