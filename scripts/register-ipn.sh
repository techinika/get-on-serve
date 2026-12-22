#!/usr/bin/env bash
# One-time Pesapal IPN registration.
#
# Pesapal needs a registered notification URL and returns an ipn_id that must be
# sent with every order. Registering on each request would create duplicates, so
# this is run once per environment and the id stored in .env.
#
# Usage: scripts/register-ipn.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# shellcheck source=scripts/lib/env.sh
source scripts/lib/env.sh
load_env .env

: "${PESAPAL_BASE_URL:?set in .env}"
: "${PESAPAL_CONSUMER_KEY:?set in .env}"
: "${PESAPAL_CONSUMER_SECRET:?set in .env}"
: "${NEXT_PUBLIC_SITE_URL:?set in .env}"

IPN_URL="${NEXT_PUBLIC_SITE_URL%/}/api/billing/pesapal/ipn"

if [[ "$IPN_URL" != https://* ]]; then
  echo "WARNING: $IPN_URL is not https. Pesapal live will reject plain http." >&2
fi

echo "Requesting token from ${PESAPAL_BASE_URL}..."
TOKEN=$(curl -sS -X POST "${PESAPAL_BASE_URL}/api/Auth/RequestToken" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d "{\"consumer_key\":\"${PESAPAL_CONSUMER_KEY}\",\"consumer_secret\":\"${PESAPAL_CONSUMER_SECRET}\"}" \
  | python3 -c 'import sys,json; print(json.load(sys.stdin).get("token") or "")')

if [[ -z "$TOKEN" ]]; then
  echo "Auth failed. Check PESAPAL_CONSUMER_KEY / SECRET and that the base URL" >&2
  echo "matches the environment those credentials belong to (sandbox vs live)." >&2
  exit 1
fi

echo "Registering IPN URL: $IPN_URL"
RESPONSE=$(curl -sS -X POST "${PESAPAL_BASE_URL}/api/URLSetup/RegisterIPN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H "Authorization: Bearer ${TOKEN}" \
  -d "{\"url\":\"${IPN_URL}\",\"ipn_notification_type\":\"POST\"}")

echo "$RESPONSE"

IPN_ID=$(echo "$RESPONSE" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("ipn_id") or "")')

if [[ -z "$IPN_ID" ]]; then
  echo "Registration failed — see the response above." >&2
  exit 1
fi

echo
echo "Add this to .env:"
echo "  PESAPAL_IPN_ID=$IPN_ID"
echo
echo "Then re-run: scripts/sync-env.sh"
