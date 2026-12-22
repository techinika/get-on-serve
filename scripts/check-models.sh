#!/usr/bin/env bash
# Probes AWS Bedrock for the models your account can actually invoke in the
# configured region, and reconciles that against the catalog.
#
# Model availability is the product of three things no seed file can know:
#   * which models Bedrock offers in the region,
#   * which ones your account has requested access to,
#   * whether the id needs a geo-prefixed inference profile.
#
# So rather than guess, this asks. Uses ListFoundationModels and
# ListInferenceProfiles, which are read-only and cost nothing.
#
# Usage: scripts/check-models.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# shellcheck source=scripts/lib/env.sh
source scripts/lib/env.sh
load_env .env

: "${AWS_ACCESS_KEY_ID:?set in .env}"
: "${AWS_SECRET_ACCESS_KEY:?set in .env}"
REGION="${AWS_REGION:-us-east-1}"

if ! command -v aws >/dev/null 2>&1; then
  cat >&2 <<'MSG'
AWS CLI not found. Install it:

  pipx install awscli        # or: sudo apt install awscli
  brew install awscli

(The gateway itself does not need the CLI — it signs requests directly. This is
only for the availability check.)
MSG
  exit 1
fi

export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_REGION="$REGION"

echo "Region: $REGION"
echo

echo "=== Foundation models offered here (on-demand, no prefix needed) ==="
if ! models=$(aws bedrock list-foundation-models \
      --region "$REGION" \
      --by-inference-type ON_DEMAND \
      --query 'modelSummaries[].modelId' \
      --output text 2>&1); then
  echo "Failed to list models:" >&2
  echo "$models" >&2
  echo >&2
  echo "If this is an auth error, check the IAM user has bedrock:ListFoundationModels." >&2
  echo "If it is an endpoint error, Bedrock may not be available in $REGION." >&2
  exit 1
fi

if [[ -z "$models" ]]; then
  echo "  (none — Bedrock offers no on-demand models in $REGION)"
else
  tr '\t' '\n' <<<"$models" | sort
fi

echo
echo "=== Cross-region inference profiles available ==="
profiles=$(aws bedrock list-inference-profiles \
  --region "$REGION" \
  --query 'inferenceProfileSummaries[].inferenceProfileId' \
  --output text 2>/dev/null || echo "")
if [[ -z "$profiles" ]]; then
  echo "  (none in $REGION)"
else
  tr '\t' '\n' <<<"$profiles" | sort
fi

echo
echo "=== Catalog reconciliation ==="
if [[ -z "${SUPABASE_DB_URL:-}" ]]; then
  echo "  SUPABASE_DB_URL not set — skipping. Run after pnpm db:push to compare."
  exit 0
fi

available=$(mktemp)
{ tr '\t' '\n' <<<"$models"; tr '\t' '\n' <<<"$profiles"; } | sed '/^$/d' | sort -u > "$available"

catalog=$(psql "$SUPABASE_DB_URL" -qtAX -c \
  "select slug || '|' || bedrock_id || '|' || enabled from public.models order by slug")

ok=0; missing=0
while IFS='|' read -r slug id enabled; do
  [[ -z "$slug" ]] && continue
  if grep -qxF "$id" "$available"; then
    printf '  %-32s %-52s AVAILABLE%s\n' "$slug" "$id" \
      "$([[ "$enabled" == "t" ]] && echo "" || echo " (disabled in catalog)")"
    ok=$((ok + 1))
  else
    printf '  %-32s %-52s NOT AVAILABLE%s\n' "$slug" "$id" \
      "$([[ "$enabled" == "t" ]] && echo " <-- ENABLED BUT UNUSABLE" || echo "")"
    missing=$((missing + 1))
  fi
done <<<"$catalog"
rm -f "$available"

echo
echo "  $ok available, $missing not available in $REGION"
echo
cat <<'MSG'
To enable a model that is available but disabled:
  update models set enabled = true where slug = '<slug>';

To disable one that is enabled but unusable:
  update models set enabled = false where slug = '<slug>';

If a model shows NOT AVAILABLE but you expect it, request access:
  AWS console -> Bedrock -> Model access
MSG
