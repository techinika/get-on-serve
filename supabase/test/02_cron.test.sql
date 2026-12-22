-- Exercises the scheduled jobs and queues. Runs after 01_money.test.sql, so the
-- fixtures from that file are already present.
\set ON_ERROR_STOP on
\pset pager off

\echo ''
\echo '-- cron jobs registered --'
do $$
declare v_count int; v_names text;
begin
  select count(*), string_agg(jobname, ', ' order by jobname)
    into v_count, v_names
    from cron.job
   where jobname in ('reconcile-stale-payments','rollup-usage',
                     'low-balance-alerts','prune-usage-events',
                     'purge-queue-archives');
  perform assert_eq('all five cron jobs scheduled', v_count, 5);
  raise notice '        %', v_names;
end $$;

\echo ''
\echo '-- queues created --'
do $$
declare v_count int;
begin
  select count(*) into v_count from pgmq.list_queues()
   where queue_name in ('payment_reconcile','notifications');
  perform assert_eq('both queues exist', v_count, 2);
end $$;

\echo ''
\echo '-- stale payment reconciliation --'
do $$
declare v_acct uuid; v_queued int; m record;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- Too recent to be considered stuck.
  insert into public.payments
    (account_id, merchant_reference, amount, currency, credit_micro_usd,
     fx_rate, order_tracking_id, status)
  values (v_acct, 'AIA-FRESH', 100, 'KES', 1000000, 129.5, 'otid-fresh', 'pending');

  v_queued := public.enqueue_stale_payments();
  perform assert_eq('recent pending payment not queued', v_queued, 0);

  -- Older than the 10-minute threshold.
  insert into public.payments
    (account_id, merchant_reference, amount, currency, credit_micro_usd,
     fx_rate, order_tracking_id, status, created_at)
  values (v_acct, 'AIA-STALE', 100, 'KES', 1000000, 129.5, 'otid-stale',
          'pending', now() - interval '30 minutes');

  v_queued := public.enqueue_stale_payments();
  perform assert_eq('stale payment queued', v_queued, 1);

  select * into m from pgmq.read('payment_reconcile', 10, 1);
  perform assert_eq('queued payload carries reference',
                    m.message->>'merchant_reference', 'AIA-STALE');
  perform pgmq.delete('payment_reconcile', m.msg_id);

  -- Abandoned payments must eventually stop being retried forever.
  insert into public.payments
    (account_id, merchant_reference, amount, currency, credit_micro_usd,
     fx_rate, order_tracking_id, status, created_at)
  values (v_acct, 'AIA-ANCIENT', 100, 'KES', 1000000, 129.5, 'otid-old',
          'pending', now() - interval '3 days');

  -- Clear the stale one so only the ancient row could match.
  update public.payments set status = 'failed' where merchant_reference = 'AIA-STALE';
  v_queued := public.enqueue_stale_payments();
  perform assert_eq('abandoned payment not retried', v_queued, 0);
end $$;

\echo ''
\echo '-- usage rollup --'
do $$
declare v_acct uuid; v_rows int; r record;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- Three requests today on one model, one of them a cache hit and one an error.
  insert into public.usage_events
    (account_id, model_slug, endpoint, input_tokens, output_tokens,
     billed_micro_usd, upstream_micro_usd, latency_ms, status_code,
     cache_hit, request_id)
  values
    (v_acct, 'nova-lite', 'chat.completions', 100, 50, 1000, 100, 300, 200, false, 'r-a'),
    (v_acct, 'nova-lite', 'chat.completions', 200, 80, 1000, 150, 400, 200, true,  'r-b'),
    (v_acct, 'nova-lite', 'chat.completions', 0,   0,  0,    0,   90,  429, false, 'r-c');

  v_rows := public.rollup_usage(2);
  perform assert_eq('rollup wrote rows', v_rows > 0, true);

  select * into r from public.usage_daily
   where account_id = v_acct and model_slug = 'nova-lite' and day = current_date;

  perform assert_eq('request count aggregated', r.requests, 3::bigint);
  perform assert_eq('input tokens summed', r.input_tokens, 300::bigint);
  perform assert_eq('cache hits counted', r.cached_requests, 1::bigint);
  perform assert_eq('errors counted', r.errors, 1::bigint);
  -- Latency averages only successful requests, so the 429 is excluded.
  perform assert_eq('latency excludes errors', r.avg_latency_ms, 350);

  -- Re-running must correct, never double-count.
  perform public.rollup_usage(2);
  select * into r from public.usage_daily
   where account_id = v_acct and model_slug = 'nova-lite' and day = current_date;
  perform assert_eq('rollup is idempotent', r.requests, 3::bigint);
end $$;

\echo ''
\echo '-- low balance alerting --'
do $$
declare v_acct uuid; v_count int; m record; v_flag timestamptz;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- Well funded: no alert.
  update public.accounts set balance_micro_usd = 10000000,
         low_balance_notified_at = null where id = v_acct;
  v_count := public.enqueue_low_balance_alerts();
  perform assert_eq('funded account not alerted', v_count, 0);

  -- Below threshold and has spent before: alert.
  update public.accounts set balance_micro_usd = 100000 where id = v_acct;
  v_count := public.enqueue_low_balance_alerts();
  perform assert_eq('low balance alerted', v_count, 1);

  select * into m from pgmq.read('notifications', 10, 1);
  perform assert_eq('notification type correct', m.message->>'type', 'low_balance');
  perform assert_eq('notification carries email', m.message->>'email', 'dev@example.com');
  perform pgmq.delete('notifications', m.msg_id);

  -- Must not re-alert on the next run.
  v_count := public.enqueue_low_balance_alerts();
  perform assert_eq('no duplicate alert', v_count, 0);

  -- Topping up clears the flag, so the next dip alerts immediately.
  update public.accounts set balance_micro_usd = 5000000 where id = v_acct;
  select low_balance_notified_at into v_flag from public.accounts where id = v_acct;
  perform assert_eq('top-up resets notify flag', v_flag, null::timestamptz);

  update public.accounts set balance_micro_usd = 100000 where id = v_acct;
  v_count := public.enqueue_low_balance_alerts();
  perform assert_eq('alerts again after top-up and dip', v_count, 1);
  perform pgmq.delete('notifications', (select msg_id from pgmq.read('notifications', 10, 1)));
end $$;

\echo ''
\echo '-- dormant accounts are not nagged --'
do $$
declare v_user uuid; v_acct uuid; v_count int;
begin
  v_user := gen_random_uuid();
  insert into auth.users (id, email) values (v_user, 'dormant@example.com');
  select id into v_acct from public.accounts where owner_id = v_user;

  -- Trial credit partly below threshold, but never used the service.
  update public.accounts
     set balance_micro_usd = 1000, lifetime_spend_micro_usd = 0
   where id = v_acct;

  v_count := public.enqueue_low_balance_alerts();
  perform assert_eq('never-used account not alerted', v_count, 0);
end $$;

\echo ''
\echo '-- retention prune --'
do $$
declare v_acct uuid; v_deleted int; v_remaining int; v_rolled bigint;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  update public.app_settings set usage_retention_days = 30 where id = true;

  insert into public.usage_events
    (account_id, model_slug, endpoint, input_tokens, output_tokens,
     billed_micro_usd, latency_ms, status_code, request_id, created_at)
  values
    (v_acct, 'nova-micro', 'chat.completions', 10, 5, 1000, 50, 200, 'old-1',
     now() - interval '100 days'),
    (v_acct, 'nova-micro', 'chat.completions', 10, 5, 1000, 50, 200, 'old-2',
     now() - interval '95 days');

  v_deleted := public.prune_usage_events();
  perform assert_eq('old events deleted', v_deleted, 2);

  select count(*) into v_remaining from public.usage_events
   where created_at < now() - interval '30 days';
  perform assert_eq('nothing older than retention remains', v_remaining, 0);

  -- The ledger is the financial record and must survive pruning.
  select count(*) into v_remaining from public.ledger_entries;
  perform assert_eq('ledger untouched by pruning', v_remaining > 0, true);
end $$;

\echo ''
\echo 'ALL CRON AND QUEUE TESTS PASSED'
