-- =============================================================================
-- 0002_functions.sql — RPCs called by the gateway worker (service role only)
--
-- The worker talks to Postgres over PostgREST. Each of these collapses what
-- would otherwise be 3-5 round trips into one atomic call, which matters a lot
-- when it sits in the hot path of every API request.
-- =============================================================================

-- Prevents double-billing when a client retries and we reuse the request id.
create unique index usage_events_request_id_uniq
  on public.usage_events(request_id)
  where request_id is not null;

-- ------------------------------------------------------- gw_authenticate_key
-- Single round trip: validate key, confirm account is solvent, and return the
-- effective limits. Returns NULL-ish json when the key is unusable so the
-- worker can respond 401 without a second query.
create or replace function public.gw_authenticate_key(p_key_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  select jsonb_build_object(
    'key_id',             k.id,
    'account_id',         a.id,
    'account_status',     a.status,
    'key_status',         k.status,
    'allowed_models',     k.allowed_models,
    'rpm_limit',          k.rpm_limit,
    'spend_cap_micro_usd', k.spend_cap_micro_usd,
    'spent_micro_usd',    k.spent_micro_usd,
    'balance_micro_usd',  a.balance_micro_usd,
    'overdraft_limit_micro_usd', a.overdraft_limit_micro_usd,
    'byo_access_key_id',  a.byo_aws_access_key_id,
    'byo_secret_key',     a.byo_aws_secret_key,
    'byo_region',         a.byo_aws_region
  )
  into v
  from public.api_keys k
  join public.accounts a on a.id = k.account_id
  where k.key_hash = p_key_hash
    and k.status = 'active'
  limit 1;

  return v; -- null when no active key matches
end $$;

-- ------------------------------------------------------------ gw_record_usage
-- Atomically: log the request, debit the balance, write the ledger entry, and
-- roll up the key's spend counter.
--
-- Deliberately tolerant of a negative balance. Token counts only arrive AFTER
-- generation completes, so a request can legitimately overshoot the balance.
-- We let it land, then the next pre-flight check refuses service. The
-- alternative — killing streams mid-flight — is a far worse product.
create or replace function public.gw_record_usage(
  p_account_id         uuid,
  p_api_key_id         uuid,
  p_model_slug         text,
  p_endpoint           text,
  p_input_tokens       integer,
  p_output_tokens      integer,
  p_cache_read_tokens  integer,
  p_cache_write_tokens integer,
  p_upstream_micro_usd bigint,
  p_billed_micro_usd   bigint,
  p_latency_ms         integer,
  p_ttft_ms            integer,
  p_status_code        integer,
  p_error_code         text,
  p_streamed           boolean,
  p_cache_hit          boolean,
  p_request_id         text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance bigint;
begin
  -- Idempotency: a replayed request id is a no-op, not a second charge.
  if p_request_id is not null and exists (
    select 1 from public.usage_events where request_id = p_request_id
  ) then
    select balance_micro_usd into v_balance
      from public.accounts where id = p_account_id;
    return jsonb_build_object('duplicate', true, 'balance_micro_usd', v_balance);
  end if;

  insert into public.usage_events (
    account_id, api_key_id, model_slug, endpoint,
    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
    upstream_micro_usd, billed_micro_usd, latency_ms, ttft_ms,
    status_code, error_code, streamed, cache_hit, request_id
  ) values (
    p_account_id, p_api_key_id, p_model_slug, p_endpoint,
    p_input_tokens, p_output_tokens, p_cache_read_tokens, p_cache_write_tokens,
    p_upstream_micro_usd, p_billed_micro_usd, p_latency_ms, p_ttft_ms,
    p_status_code, p_error_code, p_streamed, p_cache_hit, p_request_id
  );

  -- Failed upstream calls are logged but never billed.
  if p_billed_micro_usd <= 0 then
    select balance_micro_usd into v_balance
      from public.accounts where id = p_account_id;
    return jsonb_build_object('balance_micro_usd', v_balance, 'billed', 0);
  end if;

  update public.accounts
     set balance_micro_usd      = balance_micro_usd - p_billed_micro_usd,
         lifetime_spend_micro_usd = lifetime_spend_micro_usd + p_billed_micro_usd
   where id = p_account_id
  returning balance_micro_usd into v_balance;

  insert into public.ledger_entries
    (account_id, kind, amount_micro_usd, balance_after, reference, description, metadata)
  values (
    p_account_id, 'usage', -p_billed_micro_usd, v_balance, p_request_id,
    p_model_slug || ' · ' || p_input_tokens || ' in / ' || p_output_tokens || ' out',
    jsonb_build_object('model', p_model_slug, 'endpoint', p_endpoint)
  );

  if p_api_key_id is not null then
    update public.api_keys
       set spent_micro_usd = spent_micro_usd + p_billed_micro_usd,
           last_used_at    = now()
     where id = p_api_key_id;
  end if;

  return jsonb_build_object('balance_micro_usd', v_balance, 'billed', p_billed_micro_usd);
end $$;

-- ------------------------------------------------------------ credit_payment
-- Called by the Pesapal IPN handler. The `credited_at` guard makes this safe to
-- call repeatedly — Pesapal retries IPNs, and a double credit is real money.
create or replace function public.credit_payment(
  p_merchant_reference text,
  p_order_tracking_id  text,
  p_status             text,
  p_payment_method     text,
  p_confirmation_code  text,
  p_raw                jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p record;
  v_balance bigint;
begin
  select * into p from public.payments
   where merchant_reference = p_merchant_reference
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payment_not_found');
  end if;

  if p.credited_at is not null then
    return jsonb_build_object('ok', true, 'reason', 'already_credited',
                              'payment_id', p.id);
  end if;

  update public.payments
     set status            = p_status,
         order_tracking_id = coalesce(p_order_tracking_id, order_tracking_id),
         payment_method    = p_payment_method,
         confirmation_code = p_confirmation_code,
         raw_status        = p_raw
   where id = p.id;

  if p_status <> 'completed' then
    return jsonb_build_object('ok', true, 'reason', 'not_completed',
                              'status', p_status);
  end if;

  update public.accounts
     set balance_micro_usd        = balance_micro_usd + p.credit_micro_usd,
         lifetime_topup_micro_usd = lifetime_topup_micro_usd + p.credit_micro_usd
   where id = p.account_id
  returning balance_micro_usd into v_balance;

  insert into public.ledger_entries
    (account_id, kind, amount_micro_usd, balance_after, reference, description, metadata)
  values (
    p.account_id, 'topup', p.credit_micro_usd, v_balance, p.merchant_reference,
    'Top-up ' || p.currency || ' ' || p.amount,
    jsonb_build_object('provider', p.provider, 'fx_rate', p.fx_rate,
                       'confirmation_code', p_confirmation_code)
  );

  update public.payments set credited_at = now() where id = p.id;

  return jsonb_build_object('ok', true, 'credited', p.credit_micro_usd,
                            'balance_micro_usd', v_balance);
end $$;

-- ------------------------------------------------------------- usage summary
-- Powers the dashboard charts in one query instead of pulling raw events to the
-- client and aggregating in JS.
create or replace function public.usage_summary(
  p_account_id uuid,
  p_days       integer default 30
)
returns table (
  day            date,
  requests       bigint,
  input_tokens   bigint,
  output_tokens  bigint,
  billed_micro_usd bigint,
  errors         bigint
)
language sql
security definer
set search_path = public
as $$
  select
    date_trunc('day', created_at)::date as day,
    count(*)                            as requests,
    coalesce(sum(input_tokens), 0)      as input_tokens,
    coalesce(sum(output_tokens), 0)     as output_tokens,
    coalesce(sum(billed_micro_usd), 0)  as billed_micro_usd,
    count(*) filter (where status_code >= 400) as errors
  from public.usage_events
  where account_id = p_account_id
    and created_at >= now() - (p_days || ' days')::interval
  group by 1
  order by 1;
$$;
