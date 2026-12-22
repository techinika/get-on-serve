#!/usr/bin/env bash
# Applies migrations and runs the SQL test suite against a Postgres container.
#
# Verifying the schema against real Postgres matters more here than anywhere
# else in the codebase: these functions compute money, and a plpgsql mistake
# (wrong rounding, a record variable with no named fields, a missing lock)
# cannot be caught by TypeScript.
#
# Runs against the `postgres` database because pg_cron can only be installed
# there — the same constraint applies on a real Supabase project.
#
# Start the container first:
#   docker run -d --name serve-sb -e POSTGRES_PASSWORD=test \
#     -p 55434:5432 supabase/postgres:15.8.1.060
#
# Usage: supabase/test/run.sh [port]
set -euo pipefail
cd "$(dirname "$0")/../.."

PORT="${1:-55434}"
export PGPASSWORD="${PGPASSWORD:-test}"
PSQL=(psql -h localhost -p "$PORT" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q)

echo "=== reset ==="
# Tests must be repeatable. Cron jobs and pgmq queues live outside the public
# schema, so dropping it is not enough on its own.
"${PSQL[@]}" <<'SQL' >/dev/null
do $$
declare j record;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    for j in select jobname from cron.job loop
      perform cron.unschedule(j.jobname);
    end loop;
  end if;

  if exists (select 1 from pg_extension where extname = 'pgmq') then
    for j in select queue_name from pgmq.list_queues() loop
      perform pgmq.drop_queue(j.queue_name);
    end loop;
  end if;
end $$;

drop schema if exists public cascade;
create schema public;
drop schema if exists auth cascade;
SQL
echo "ok"

echo
echo "=== harness ==="
"${PSQL[@]}" -f supabase/test/00_harness.sql >/dev/null
echo "ok"

echo
echo "=== migrations ==="
for f in supabase/migrations/*.sql; do
  printf '%-34s' "$(basename "$f")"
  if out=$("${PSQL[@]}" -f "$f" 2>&1); then
    echo "ok"
  else
    echo "FAILED"
    echo "$out" >&2
    exit 1
  fi
done

echo
echo "=== tests ==="
status=0
for f in supabase/test/*.test.sql; do
  if ! out=$("${PSQL[@]}" -f "$f" 2>&1); then status=1; fi
  # Strip only the NOTICE prefix. An earlier version stripped ERROR too, which
  # made a failed migration or an aborted DO block look like a test that simply
  # stopped printing — the worst possible failure mode for a test harness.
  echo "$out" \
    | grep -E "PASS|FAIL|ERROR|^--|^ALL|^ +" \
    | sed -E 's/^psql:[^ ]+ NOTICE: +//' \
    | sed -E 's/^psql:([^ ]+) ERROR: +/ERROR in \1: /'
done

exit $status
