#!/usr/bin/env bash
# Post-deploy sanity check: confirms the schema, pricing authority, cron jobs and
# queues actually landed, and that pricing arithmetic works against live data.
#
# Worth running after every `db-push`: a migration can apply cleanly while still
# leaving pg_cron uninstalled (Supabase restricts it to the `postgres` database)
# or the catalog unseeded.
#
# Usage: scripts/db-verify.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# shellcheck source=scripts/lib/env.sh
source scripts/lib/env.sh
load_env .env

if [[ -z "${SUPABASE_DB_URL:-}" ]]; then
  echo "SUPABASE_DB_URL is not set in .env (see scripts/db-push.sh --psql)" >&2
  exit 1
fi

psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
\pset pager off
\echo '--- tables ---'
select table_name
  from information_schema.tables
 where table_schema = 'public'
   and table_name in ('accounts','api_keys','models','usage_events',
                      'ledger_entries','payments','pricing_config',
                      'app_settings','usage_daily')
 order by table_name;

\echo ''
\echo '--- money functions ---'
select proname
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and proname in ('calc_request_cost','gw_record_usage','gw_authorize_request',
                   'credit_payment','rollup_usage','queue_read')
 order by proname;

\echo ''
\echo '--- catalog seeded ---'
select count(*) as total,
       count(*) filter (where enabled) as enabled,
       count(*) filter (where enabled and requires_inference_profile) as enabled_needing_profile
  from public.models;

\echo ''
\echo '--- pricing policy ---'
select markup, min_billable_micro_usd, signup_grant_micro_usd
  from public.pricing_config;

\echo ''
\echo '--- live cost calculation (1000 in / 500 out on Sonnet) ---'
select upstream_micro_usd, billed_micro_usd, markup_applied
  from public.calc_request_cost('claude-sonnet-4-5', 1000, 500);

\echo ''
\echo '--- retail price view ---'
select slug, input_per_1m, output_per_1m, requires_inference_profile
  from public.model_pricing
 order by input_per_1m
 limit 6;

\echo ''
\echo '--- cron jobs ---'
select jobname, schedule, active from cron.job order by jobname;

\echo ''
\echo '--- queues ---'
select queue_name from pgmq.list_queues() order by queue_name;

\echo ''
\echo '--- RLS enabled on every public table ---'
select tablename, rowsecurity
  from pg_tables
 where schemaname = 'public'
 order by rowsecurity, tablename;
SQL

echo
echo "If cron.job or pgmq.list_queues() errored, 0007 did not apply — pg_cron"
echo "must be installed in the 'postgres' database. Enable pg_cron, pg_net and"
echo "pgmq under Database -> Extensions in the dashboard, then re-run db-push."
