-- =============================================================================
-- 0007_cron_and_queues.sql
--
-- Scheduled work and async jobs, using Supabase's own integrations:
--   pg_cron  — scheduling
--   pgmq     — durable queues
--   pg_net   — outbound HTTP from Postgres
--
-- Four jobs, each solving a real failure mode:
--   1. Stale payment reconciliation — Pesapal IPNs can be lost. Without this a
--      customer who paid never receives credit and has to open a ticket.
--   2. Daily usage rollup — the dashboard aggregates 30 days of usage_events on
--      every page load. That is fine at launch and unusable at scale.
--   3. Retention cleanup — usage_events grows without bound. The ledger is kept
--      forever (it is the financial record); raw request logs are not.
--   4. Low-balance notification — customers should learn they are out of credit
--      from an email, not from production 402s.
-- =============================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;
create extension if not exists pgmq;

-- ------------------------------------------------------------ app_settings
-- Values pg_cron jobs need in order to call back into the app. Service-role
-- only; never exposed to a client.
--
-- For production, Supabase Vault (`vault.create_secret`) is the better home for
-- the shared secret. This table keeps the migration self-contained.
create table public.app_settings (
  id          boolean primary key default true check (id),
  site_url    text not null default 'http://localhost:3000',
  -- Shared secret proving a request to the maintenance endpoints came from
  -- pg_cron and not the public internet.
  --
  -- Built from two UUIDs rather than pgcrypto's gen_random_bytes(): on Supabase
  -- pgcrypto is installed into the `extensions` schema, which is not on the
  -- search_path when a column DEFAULT expression is parsed, so gen_random_bytes
  -- fails here. gen_random_uuid() is core in PG13+ and always resolvable. Two
  -- of them give 64 hex chars / 256 bits.
  cron_secret text not null default (
    replace(gen_random_uuid()::text, '-', '') ||
    replace(gen_random_uuid()::text, '-', '')
  ),
  -- Notify when a balance drops below this. 500000 micro-USD = $0.50.
  low_balance_threshold_micro_usd bigint not null default 500000,
  -- Raw request logs older than this are deleted. Ledger entries are not.
  usage_retention_days integer not null default 90,
  updated_at  timestamptz not null default now()
);

insert into public.app_settings (id) values (true);

alter table public.app_settings enable row level security;
create policy "app_settings is service-role only"
  on public.app_settings for select using (false);

create trigger app_settings_touch before update on public.app_settings
  for each row execute function public.touch_updated_at();

-- Tracks notification state so an alert fires once per crossing rather than
-- every time the cron runs.
alter table public.accounts
  add column low_balance_notified_at timestamptz;

-- =========================================================== 1. reconciliation
-- Marks payments that have been pending too long, and asks the app to re-check
-- them against Pesapal.
--
-- The HTTP call has to go through our own API because confirming a payment
-- requires the Pesapal OAuth flow (token request, then status lookup), which is
-- not something to implement in plpgsql.
create or replace function public.enqueue_stale_payments()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer := 0;
  p       record;
begin
  -- 10 minutes is comfortably longer than a normal M-Pesa confirmation, so this
  -- only picks up genuinely stuck payments.
  for p in
    select merchant_reference, order_tracking_id
      from public.payments
     where status = 'pending'
       and credited_at is null
       and order_tracking_id is not null
       and created_at < now() - interval '10 minutes'
       -- Give up after 24h; anything older is abandoned, not delayed.
       and created_at > now() - interval '24 hours'
     order by created_at
     limit 100
  loop
    perform pgmq.send('payment_reconcile', jsonb_build_object(
      'merchant_reference', p.merchant_reference,
      'order_tracking_id',  p.order_tracking_id
    ));
    v_count := v_count + 1;
  end loop;

  return v_count;
end $$;

-- Asks the Next.js app to drain the queue. pg_net is fire-and-forget: it
-- returns a request id immediately rather than blocking the cron worker.
create or replace function public.trigger_maintenance(p_path text)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  s          record;
  v_request_id bigint;
begin
  select site_url, cron_secret into s from public.app_settings where id = true;

  select net.http_post(
    url     := s.site_url || p_path,
    body    := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', s.cron_secret
    ),
    timeout_milliseconds := 10000
  ) into v_request_id;

  return v_request_id;
end $$;

-- ============================================================ 2. usage rollup
-- Pre-aggregated daily usage. The dashboard reads this instead of scanning
-- usage_events.
create table public.usage_daily (
  account_id        uuid not null references public.accounts(id) on delete cascade,
  day               date not null,
  model_slug        text not null,
  requests          bigint not null default 0,
  input_tokens      bigint not null default 0,
  output_tokens     bigint not null default 0,
  cached_requests   bigint not null default 0,
  billed_micro_usd  bigint not null default 0,
  upstream_micro_usd bigint not null default 0,
  errors            bigint not null default 0,
  avg_latency_ms    integer not null default 0,
  updated_at        timestamptz not null default now(),
  primary key (account_id, day, model_slug)
);

create index usage_daily_account_day_idx on public.usage_daily(account_id, day desc);

alter table public.usage_daily enable row level security;
create policy "read own daily usage"
  on public.usage_daily for select
  using (public.owns_account(account_id));

-- Recomputes a window of days from scratch. Idempotent, so a re-run after a
-- failure simply corrects the numbers rather than double-counting.
create or replace function public.rollup_usage(p_days integer default 2)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_rows integer;
begin
  insert into public.usage_daily (
    account_id, day, model_slug, requests, input_tokens, output_tokens,
    cached_requests, billed_micro_usd, upstream_micro_usd, errors,
    avg_latency_ms, updated_at
  )
  select
    account_id,
    created_at::date,
    model_slug,
    count(*),
    sum(input_tokens),
    sum(output_tokens),
    count(*) filter (where cache_hit),
    sum(billed_micro_usd),
    sum(upstream_micro_usd),
    count(*) filter (where status_code >= 400),
    coalesce(avg(latency_ms) filter (where status_code < 400), 0)::integer,
    now()
  from public.usage_events
  where created_at >= (current_date - p_days)
  group by account_id, created_at::date, model_slug
  on conflict (account_id, day, model_slug) do update set
    requests           = excluded.requests,
    input_tokens       = excluded.input_tokens,
    output_tokens      = excluded.output_tokens,
    cached_requests    = excluded.cached_requests,
    billed_micro_usd   = excluded.billed_micro_usd,
    upstream_micro_usd = excluded.upstream_micro_usd,
    errors             = excluded.errors,
    avg_latency_ms     = excluded.avg_latency_ms,
    updated_at         = now();

  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- ========================================================== 3. data retention
create or replace function public.prune_usage_events()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_days integer;
  v_rows integer;
begin
  select usage_retention_days into v_days from public.app_settings where id = true;

  -- Roll up before deleting, otherwise history vanishes from the dashboard
  -- along with the raw rows.
  perform public.rollup_usage(v_days + 1);

  -- Bounded delete: an unbounded one on a large table would hold locks long
  -- enough to stall live inserts. The cron re-runs, so leftovers get cleared.
  with doomed as (
    select id from public.usage_events
     where created_at < now() - (v_days || ' days')::interval
     limit 50000
  )
  delete from public.usage_events e using doomed d where e.id = d.id;

  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- =================================================== 4. low-balance alerting
create or replace function public.enqueue_low_balance_alerts()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_threshold bigint;
  v_count     integer := 0;
  a           record;
begin
  select low_balance_threshold_micro_usd into v_threshold
    from public.app_settings where id = true;

  for a in
    select acc.id, acc.balance_micro_usd, u.email
      from public.accounts acc
      join auth.users u on u.id = acc.owner_id
     where acc.status = 'active'
       and acc.balance_micro_usd < v_threshold
       -- Only accounts that have actually used the service; a dormant signup
       -- with unspent trial credit does not need a top-up email.
       and acc.lifetime_spend_micro_usd > 0
       -- Fire once per crossing, and allow a re-notify after 7 days.
       and (acc.low_balance_notified_at is null
            or acc.low_balance_notified_at < now() - interval '7 days')
     limit 500
  loop
    perform pgmq.send('notifications', jsonb_build_object(
      'type',       'low_balance',
      'account_id', a.id,
      'email',      a.email,
      'balance_micro_usd', a.balance_micro_usd
    ));

    update public.accounts
       set low_balance_notified_at = now()
     where id = a.id;

    v_count := v_count + 1;
  end loop;

  return v_count;
end $$;

-- Clears the flag once an account is funded again, so the next time it runs low
-- the alert fires immediately rather than waiting out the 7-day window.
create or replace function public.reset_low_balance_flag()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.balance_micro_usd > old.balance_micro_usd
     and new.low_balance_notified_at is not null then
    new.low_balance_notified_at := null;
  end if;
  return new;
end $$;

create trigger accounts_reset_low_balance
  before update of balance_micro_usd on public.accounts
  for each row execute function public.reset_low_balance_flag();

-- ================================================================== queues
select pgmq.create('payment_reconcile');
select pgmq.create('notifications');

-- --------------------------------------------------- queue access wrappers
-- PostgREST can only call functions in exposed schemas, and Supabase's
-- `pgmq_public` wrappers only exist if the Queues integration is enabled.
-- Defining our own keeps the app working on any project and lets us pin the
-- exact signatures rather than tracking theirs.
--
-- Service-role only: these are drained by cron-triggered API routes, never by
-- a browser.
create or replace function public.queue_read(
  p_queue  text,
  p_vt     integer default 60,
  p_qty    integer default 20
)
returns table (msg_id bigint, read_ct integer, enqueued_at timestamptz, message jsonb)
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Whitelisted queue names. Without this the parameter would be a path into
  -- any queue in the database.
  if p_queue not in ('payment_reconcile', 'notifications') then
    raise exception 'Unknown queue: %', p_queue;
  end if;

  return query
    select r.msg_id, r.read_ct, r.enqueued_at, r.message
      from pgmq.read(p_queue, p_vt, least(p_qty, 100)) r;
end $$;

create or replace function public.queue_archive(p_queue text, p_msg_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_queue not in ('payment_reconcile', 'notifications') then
    raise exception 'Unknown queue: %', p_queue;
  end if;
  return pgmq.archive(p_queue, p_msg_id);
end $$;

revoke all on function public.queue_read(text, integer, integer)
  from public, anon, authenticated;
revoke all on function public.queue_archive(text, bigint)
  from public, anon, authenticated;


-- ================================================================ schedules
-- Times are UTC. Each job is wrapped so a failure is logged by pg_cron rather
-- than aborting the surrounding transaction.

-- Stuck payments: every 5 minutes. Money owed to a customer should not sit
-- unresolved longer than that.
select cron.schedule(
  'reconcile-stale-payments',
  '*/5 * * * *',
  $$
    select public.enqueue_stale_payments();
    select public.trigger_maintenance('/api/cron/reconcile-payments');
  $$
);

-- Usage rollup: hourly, recomputing today and yesterday to absorb any late
-- arrivals from the metering path.
select cron.schedule(
  'rollup-usage',
  '7 * * * *',
  $$ select public.rollup_usage(2); $$
);

-- Low-balance alerts: hourly, offset from the rollup so the two don't contend.
select cron.schedule(
  'low-balance-alerts',
  '23 * * * *',
  $$
    select public.enqueue_low_balance_alerts();
    select public.trigger_maintenance('/api/cron/notifications');
  $$
);

-- Retention: daily at 03:30 UTC, off-peak.
select cron.schedule(
  'prune-usage-events',
  '30 3 * * *',
  $$ select public.prune_usage_events(); $$
);

-- Archived pgmq messages accumulate forever otherwise.
select cron.schedule(
  'purge-queue-archives',
  '45 3 * * *',
  $$
    delete from pgmq.a_payment_reconcile where archived_at < now() - interval '30 days';
    delete from pgmq.a_notifications     where archived_at < now() - interval '30 days';
  $$
);

-- ------------------------------------------------------------------ grants
revoke all on function public.enqueue_stale_payments()       from public, anon, authenticated;
revoke all on function public.enqueue_low_balance_alerts()   from public, anon, authenticated;
revoke all on function public.trigger_maintenance(text)      from public, anon, authenticated;
revoke all on function public.rollup_usage(integer)          from public, anon, authenticated;
revoke all on function public.prune_usage_events()           from public, anon, authenticated;
