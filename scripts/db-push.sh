#!/usr/bin/env bash
# Applies all migrations to the linked Supabase project.
#
# Two paths:
#   CLI  — `supabase db push` (global install, or npx if not installed)
#   psql — pipes the SQL files through psql in order
#
# The psql path is the more robust of the two: it records each applied file in
# `public.schema_migrations`, skips anything already recorded, and wraps each
# migration in a transaction so a mid-file failure rolls back cleanly. The
# migrations are not individually idempotent (0001 uses bare `create table`), so
# that bookkeeping is what makes a retry possible after 0007 fails for want of
# pg_cron.
#
# Usage:
#   scripts/db-push.sh              # CLI path (auto-uses npx)
#   scripts/db-push.sh --psql       # psql path
#   scripts/db-push.sh --psql --dry # preview only
set -euo pipefail
cd "$(dirname "$0")/.."

# shellcheck source=scripts/lib/env.sh
source scripts/lib/env.sh
load_env .env

MODE="${1:-cli}"
DRY="${2:-}"

# -------------------------------------------------------------- psql path
if [[ "$MODE" == "--psql" ]]; then
  if [[ -z "${SUPABASE_DB_URL:-}" ]]; then
    cat >&2 <<'MSG'
SUPABASE_DB_URL is not set in .env.

Supabase dashboard -> Project Settings -> Database -> Connection string.

Use the SESSION POOLER, not the direct connection:

  SUPABASE_DB_URL=postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres

Two traps worth knowing:
  * The direct host (db.<ref>.supabase.co) resolves to IPv6 ONLY. On an
    IPv4-only network it fails with a generic connection error. The pooler is
    reachable over IPv4.
  * Port 5432 is session mode and supports CREATE EXTENSION. Port 6543 is the
    transaction pooler and does not, so migrations fail on 0007.

Note the pooler username is `postgres.<ref>`, not plain `postgres`.

If the password contains @ : / ? # or %, percent-encode it:
  @ -> %40   : -> %3A   / -> %2F   ? -> %3F   # -> %23   % -> %25
A `$` needs no encoding.
MSG
    exit 1
  fi

  # An unencoded @ or / in the password yields a baffling "could not translate
  # host name" error, so catch it here with a message that names the fix.
  userinfo="${SUPABASE_DB_URL#*://}"; userinfo="${userinfo%%@*}"
  if [[ "$(tr -cd '@' <<<"$SUPABASE_DB_URL" | wc -c)" -gt 1 ]]; then
    echo "SUPABASE_DB_URL contains more than one '@' — percent-encode the one in your password as %40." >&2
    exit 1
  fi
  if [[ "$userinfo" == */* ]]; then
    echo "SUPABASE_DB_URL password appears to contain an unencoded '/' — encode it as %2F." >&2
    exit 1
  fi

  psqlq() { psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -qtAX "$@"; }

  echo "Connecting..."
  if ! server=$(psqlq -c "select current_database() || ' / ' || version()" 2>&1); then
    # Never echo the raw error: libpq embeds the full URI, password included, in
    # some failure modes.
    echo "Connection failed. Check SUPABASE_DB_URL host, port and password encoding." >&2
    echo "Hint: port must be 5432 (session pooler or direct), not 6543." >&2
    exit 1
  fi
  echo "  $server"

  psqlq -c "set client_min_messages = warning;
            create table if not exists public.schema_migrations (
              version     text primary key,
              applied_at  timestamptz not null default now()
            );" >/dev/null

  applied=$(psqlq -c "select version from public.schema_migrations" | tr -d '\r')

  pending=()
  total=0
  for f in supabase/migrations/*.sql; do
    total=$((total + 1))
    v="$(basename "$f")"
    grep -qxF "$v" <<<"$applied" || pending+=("$f")
  done

  if [[ ${#pending[@]} -eq 0 ]]; then
    echo "Nothing to apply — all $total migrations already recorded."
    echo "Verify with: pnpm db:verify"
    exit 0
  fi

  echo
  echo "Pending (${#pending[@]}):"
  for f in "${pending[@]}"; do echo "  $(basename "$f")"; done

  if [[ "$DRY" == "--dry" ]]; then
    echo
    echo "Dry run — nothing applied."
    exit 0
  fi

  echo
  for f in "${pending[@]}"; do
    v="$(basename "$f")"
    printf '%-34s' "$v"
    # --single-transaction: a mid-file failure rolls the whole migration back,
    # so a retry starts from clean state instead of tripping over half-created
    # objects. None of these migrations use statements that forbid transactions
    # (no CREATE INDEX CONCURRENTLY, no ALTER TYPE ... ADD VALUE).
    if out=$(psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 --single-transaction -q -f "$f" 2>&1); then
      psqlq -c "insert into public.schema_migrations (version) values ('$v')
                on conflict (version) do nothing;" >/dev/null
      echo "ok"
    else
      echo "FAILED"
      echo "$out" >&2
      echo >&2
      if grep -qiE 'extension "(pg_cron|pg_net|pgmq)" is not available|permission denied to create extension|can only create extension in database postgres' <<<"$out"; then
        cat >&2 <<'MSG'
This migration needs pg_cron, pg_net and pgmq. Enable them first:

  Supabase dashboard -> Database -> Extensions -> enable pg_cron, pg_net, pgmq

then re-run. Already-applied migrations are recorded and will be skipped.
MSG
      fi
      exit 1
    fi
  done

  echo
  echo "All migrations applied. Verify with: pnpm db:verify"
  exit 0
fi

# --------------------------------------------------------------- CLI path
# Prefer a global install; fall back to npx so no global install is required.
if command -v supabase >/dev/null 2>&1; then
  SUPABASE=(supabase)
elif command -v npx >/dev/null 2>&1; then
  # --yes skips the install prompt. Pinned to a major version so a future
  # breaking release cannot silently change how migrations are applied.
  SUPABASE=(npx --yes supabase@2)
  echo "Using npx supabase@2 (no global install found)."
else
  cat >&2 <<'MSG'
Neither the Supabase CLI nor npx was found. Use the psql path instead:

  pnpm db:push:psql
MSG
  exit 1
fi

if [[ -z "${SUPABASE_PROJECT_REF:-}" ]]; then
  echo "SUPABASE_PROJECT_REF is not set in .env" >&2
  exit 1
fi

# `link` requires supabase/config.toml. Our migrations already live in
# supabase/migrations, which is exactly where the CLI expects them, so init only
# needs to create the config.
if [[ ! -f supabase/config.toml ]]; then
  echo "No supabase/config.toml — running init..."
  "${SUPABASE[@]}" init --force
fi

# `link` otherwise prompts for the database password. Derive it from
# SUPABASE_DB_URL so the command is non-interactive and CI-safe.
if [[ -z "${SUPABASE_DB_PASSWORD:-}" && -n "${SUPABASE_DB_URL:-}" ]]; then
  SUPABASE_DB_PASSWORD=$(python3 -c '
import os, sys
from urllib.parse import urlsplit, unquote
try:
    print(unquote(urlsplit(os.environ["SUPABASE_DB_URL"]).password or ""))
except Exception:
    print("")
' 2>/dev/null || true)
  export SUPABASE_DB_PASSWORD
fi

if [[ -z "${SUPABASE_DB_PASSWORD:-}" ]]; then
  echo "Note: no database password available; the CLI will prompt for it." >&2
  echo "      Set SUPABASE_DB_URL (or SUPABASE_DB_PASSWORD) in .env to avoid this." >&2
fi

"${SUPABASE[@]}" link --project-ref "$SUPABASE_PROJECT_REF"
"${SUPABASE[@]}" db push

echo
echo "Migrations applied. Verify with: pnpm db:verify"
