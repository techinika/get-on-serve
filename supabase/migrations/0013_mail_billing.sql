-- =============================================================================
-- 0013_mail_billing.sql
--
-- Routes mail usage through the SAME ledger and balance as inference.
--
-- gw_record_usage gains a product parameter and dispatches to the right pricing
-- function. Everything after the price is computed — debit, ledger entry, key
-- spend rollup, idempotency — is identical for both products, because money is
-- money regardless of what produced the charge.
--
-- gw_authorize_request gains a product gate: the key must carry the scope and
-- the account must have the product enabled.
-- =============================================================================

-- ============================================================ record usage
drop function if exists public.gw_record_usage(
  uuid, uuid, text, text, integer, integer, integer, integer,
  integer, integer, integer, text, boolean, boolean, text
);

create or replace function public.gw_record_usage(
  p_account_id         uuid,
  p_api_key_id         uuid,
  p_model_slug         text,      -- model slug for ai, mail_rates key for mail
  p_endpoint           text,
  p_input_tokens       integer,
  p_output_tokens      integer,
  p_cache_read_tokens  integer,
  p_cache_write_tokens integer,
  p_latency_ms         integer,
  p_ttft_ms            integer,
  p_status_code        integer,
  p_error_code         text,
  p_streamed           boolean,
  p_cache_hit          boolean,
  p_request_id         text,
  p_product            text default 'ai',
  p_message_count      integer default null,
  p_payload_bytes      bigint default null,
  p_recipient_count    integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c         record;
  v_balance bigint;
  v_billed  bigint;
  v_source  text;
begin
  -- Idempotency: a replayed request id is a no-op, never a second charge.
  if p_request_id is not null and exists (
    select 1 from public.usage_events where request_id = p_request_id
  ) then
    select balance_micro_usd into v_balance
      from public.accounts where id = p_account_id;
    return jsonb_build_object('duplicate', true, 'balance_micro_usd', v_balance,
                              'billed_micro_usd', 0);
  end if;

  -- Dispatch on product. Each pricing function stays small enough to verify on
  -- its own; a single generic one would be harder to reason about and to test.
  if p_product = 'mail' then
    select * into c from public.calc_mail_cost(
      p_model_slug, coalesce(p_message_count, 0), coalesce(p_payload_bytes, 0)
    );
  else
    select * into c from public.calc_request_cost(
      p_model_slug, p_input_tokens, p_output_tokens,
      p_cache_read_tokens, p_cache_write_tokens, p_cache_hit
    );
  end if;

  -- Failed calls are logged for debugging but never billed.
  if p_status_code >= 400 then
    v_billed := 0;
    v_source := 'error';
  else
    v_billed := c.billed_micro_usd;
    v_source := c.billed_source;
  end if;

  insert into public.usage_events (
    account_id, api_key_id, model_slug, endpoint, product,
    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
    message_count, payload_bytes, recipient_count,
    upstream_micro_usd, billed_micro_usd, markup_applied, billed_source,
    latency_ms, ttft_ms, status_code, error_code, streamed, cache_hit, request_id
  ) values (
    p_account_id, p_api_key_id, p_model_slug, p_endpoint, p_product,
    p_input_tokens, p_output_tokens, p_cache_read_tokens, p_cache_write_tokens,
    p_message_count, p_payload_bytes, p_recipient_count,
    case when v_billed > 0 then c.upstream_micro_usd else 0 end,
    v_billed, c.markup_applied, v_source,
    p_latency_ms, p_ttft_ms, p_status_code, p_error_code,
    p_streamed, p_cache_hit, p_request_id
  );

  if v_billed <= 0 then
    select balance_micro_usd into v_balance
      from public.accounts where id = p_account_id;
    return jsonb_build_object('balance_micro_usd', v_balance,
                              'billed_micro_usd', 0, 'source', v_source);
  end if;

  update public.accounts
     set balance_micro_usd        = balance_micro_usd - v_billed,
         lifetime_spend_micro_usd = lifetime_spend_micro_usd + v_billed
   where id = p_account_id
  returning balance_micro_usd into v_balance;

  insert into public.ledger_entries
    (account_id, kind, amount_micro_usd, balance_after, reference, description, metadata)
  values (
    p_account_id, 'usage', -v_billed, v_balance, p_request_id,
    case
      when p_product = 'mail'
        then 'mail · ' || coalesce(p_message_count, 0) || ' message(s)'
      else p_model_slug || ' · ' || p_input_tokens || ' in / ' || p_output_tokens || ' out'
    end,
    jsonb_build_object(
      'product', p_product,
      'rate_key', p_model_slug,
      'endpoint', p_endpoint,
      'upstream_micro_usd', c.upstream_micro_usd,
      'markup', c.markup_applied
    )
  );

  if p_api_key_id is not null then
    update public.api_keys
       set spent_micro_usd = spent_micro_usd + v_billed,
           last_used_at    = now()
     where id = p_api_key_id;
  end if;

  return jsonb_build_object(
    'balance_micro_usd', v_balance,
    'billed_micro_usd',  v_billed,
    'upstream_micro_usd', c.upstream_micro_usd,
    'source', v_source
  );
end $$;

revoke all on function public.gw_record_usage(
  uuid, uuid, text, text, integer, integer, integer, integer,
  integer, integer, integer, text, boolean, boolean, text, text, integer, bigint, integer
) from public, anon, authenticated;

-- ======================================================== authorize + gate
-- CREATE OR REPLACE cannot ADD a parameter — it creates a second function with
-- a different signature, leaving the old one in place. Callers passing fewer
-- arguments than both signatures accept then fail with "function is not unique".
-- The previous 5-argument version must therefore be dropped explicitly.
drop function if exists public.gw_authorize_request(text, text, integer, integer, uuid);

create or replace function public.gw_authorize_request(
  p_key_hash          text,
  p_model_slug        text default null,
  p_max_output_tokens integer default 0,
  p_est_input_tokens  integer default 0,
  p_account_id        uuid default null,
  p_product           text default 'ai'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a   record;
  m   record;
  cfg record;
  app record;
  v_key_id         uuid    := null;
  v_allowed_models text[]  := '{}';
  v_scopes         text[]  := '{ai,mail}';
  v_rpm_limit      integer := 30;
  v_tpm_limit      integer := 200000;
  v_spend_cap      bigint  := null;
  v_spent          bigint  := 0;
  v_acct_id        uuid;
  v_worst          bigint  := 0;
  v_spendable      bigint;
  v_byo            boolean := false;
begin
  select * into cfg from public.pricing_config where id = true;
  select * into app from public.app_settings  where id = true;

  if p_account_id is not null then
    -- Session-authenticated dashboard traffic: no api_keys row, so it carries
    -- every scope and relies on the account-level product flags below.
    v_acct_id := p_account_id;
  else
    select ak.id, ak.allowed_models, ak.rpm_limit, ak.tpm_limit,
           ak.spend_cap_micro_usd, ak.spent_micro_usd, ak.account_id, ak.scopes
      into v_key_id, v_allowed_models, v_rpm_limit, v_tpm_limit,
           v_spend_cap, v_spent, v_acct_id, v_scopes
      from public.api_keys ak
     where ak.key_hash = p_key_hash and ak.status = 'active';

    if not found then
      return jsonb_build_object('ok', false, 'reason', 'invalid_key');
    end if;
  end if;

  select * into a from public.accounts where id = v_acct_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invalid_key');
  end if;

  if a.status <> 'active' then
    return jsonb_build_object('ok', false, 'reason', 'account_suspended');
  end if;

  -- Product gate, account level first.
  --
  -- Order matters for usefulness: you cannot create a mail-scoped key for a
  -- product that is not enabled, so when both are wrong "enable the product" is
  -- the actionable instruction and "scope the key" is the follow-up.
  if (p_product = 'ai' and not a.ai_enabled)
     or (p_product = 'mail' and not a.mail_enabled) then
    return jsonb_build_object('ok', false, 'reason', 'product_not_enabled',
                              'product', p_product);
  end if;

  -- Key scope. This is the boundary that stops a leaked mail key being used to
  -- burn inference credit, which costs orders of magnitude more per call.
  if not (p_product = any (v_scopes)) then
    return jsonb_build_object('ok', false, 'reason', 'product_not_in_scope',
                              'product', p_product);
  end if;

  if v_spend_cap is not null and v_spent >= v_spend_cap then
    return jsonb_build_object('ok', false, 'reason', 'spend_cap_reached');
  end if;

  -- ---------------------------------------------------------------- mail
  if p_product = 'mail' then
    -- Any balance above zero is enough: a single message costs a fraction of a
    -- cent, so a pessimistic pre-authorisation would be noise.
    if a.balance_micro_usd <= -a.overdraft_limit_micro_usd then
      return jsonb_build_object('ok', false, 'reason', 'insufficient_credit',
                                'balance_micro_usd', a.balance_micro_usd);
    end if;

    return jsonb_build_object(
      'ok',                true,
      'product',           'mail',
      'key_id',            v_key_id,
      'account_id',        a.id,
      'rpm_limit',         v_rpm_limit,
      'tpm_limit',         0,
      'balance_micro_usd', a.balance_micro_usd,
      'spend_cap_micro_usd', v_spend_cap,
      'spent_micro_usd',   v_spent,
      'allowed_models',    '{}'::text[],
      'estimated_max_micro_usd', 0,
      'prompt_cache',      false,
      'guardrail',         null,
      'model',             null,
      -- Verified identities the account may send from. Enforced in the worker
      -- so a request can never spoof a domain it does not own.
      'sender_identities', coalesce((
        select jsonb_agg(si.identity)
          from public.sender_identities si
         where si.account_id = a.id and si.status = 'verified'
      ), '[]'::jsonb),
      'byo_access_key_id', a.byo_aws_access_key_id,
      'byo_secret_key',    a.byo_aws_secret_key,
      'byo_region',        a.byo_aws_region
    );
  end if;

  -- ------------------------------------------------------------------ ai
  if p_model_slug is not null
     and coalesce(array_length(v_allowed_models, 1), 0) > 0
     and not (p_model_slug = any (v_allowed_models)) then
    return jsonb_build_object('ok', false, 'reason', 'model_not_allowed');
  end if;

  if p_model_slug is not null then
    select slug, bedrock_id, provider, api, modality, capabilities,
           context_window, max_output_tokens, supports_prompt_cache
      into m
      from public.models
     where slug = p_model_slug and enabled = true;

    if not found then
      return jsonb_build_object('ok', false, 'reason', 'model_not_found');
    end if;

    select billed_micro_usd into v_worst
      from public.calc_request_cost(
        p_model_slug,
        greatest(p_est_input_tokens, 0),
        greatest(least(p_max_output_tokens, m.max_output_tokens), 0),
        0, 0, false
      );
  end if;

  v_spendable := a.balance_micro_usd + a.overdraft_limit_micro_usd;

  if a.balance_micro_usd <= 0 and v_worst > v_spendable then
    return jsonb_build_object(
      'ok', false, 'reason', 'insufficient_credit',
      'balance_micro_usd', a.balance_micro_usd
    );
  end if;

  v_byo := a.byo_aws_access_key_id is not null and a.byo_aws_secret_key is not null;

  return jsonb_build_object(
    'ok',                 true,
    'product',            'ai',
    'key_id',             v_key_id,
    'account_id',         a.id,
    'rpm_limit',          v_rpm_limit,
    'tpm_limit',          v_tpm_limit,
    'balance_micro_usd',  a.balance_micro_usd,
    'spend_cap_micro_usd', v_spend_cap,
    'spent_micro_usd',    v_spent,
    'allowed_models',     v_allowed_models,
    'estimated_max_micro_usd', v_worst,
    'prompt_cache',       a.prompt_cache_enabled,
    'guardrail', case
      when v_byo or not app.guardrail_enabled or app.guardrail_id is null then null
      else jsonb_build_object('id', app.guardrail_id, 'version', app.guardrail_version)
    end,
    'model', case when p_model_slug is null then null else jsonb_build_object(
      'slug',                  m.slug,
      'bedrock_id',            m.bedrock_id,
      'provider',              m.provider,
      'api',                   m.api,
      'modality',              m.modality,
      'capabilities',          m.capabilities,
      'context_window',        m.context_window,
      'max_output_tokens',     m.max_output_tokens,
      'supports_prompt_cache', m.supports_prompt_cache
    ) end,
    'sender_identities',  '[]'::jsonb,
    'byo_access_key_id',  a.byo_aws_access_key_id,
    'byo_secret_key',     a.byo_aws_secret_key,
    'byo_region',         a.byo_aws_region
  );
end $$;

revoke all on function public.gw_authorize_request(text, text, integer, integer, uuid, text)
  from public, anon, authenticated;

-- ================================================= margin report by product
-- The return shape gains a `product` column, and CREATE OR REPLACE cannot
-- change a function's OUT parameters. Both functions are dropped first;
-- check_margins depends on margin_report, so it goes first. The cron job
-- resolves check_margins by name at execution time, so it needs no change.
drop function if exists public.check_margins();
drop function if exists public.margin_report(integer);

create or replace function public.margin_report(p_days integer default 7)
returns table (
  product            text,
  model_slug         text,
  requests           bigint,
  billed_micro_usd   bigint,
  upstream_micro_usd bigint,
  margin_micro_usd   bigint,
  margin_pct         numeric
)
language sql
security definer
set search_path = public
as $$
  select
    product,
    model_slug,
    count(*) as requests,
    coalesce(sum(billed_micro_usd), 0)   as billed_micro_usd,
    coalesce(sum(upstream_micro_usd), 0) as upstream_micro_usd,
    coalesce(sum(billed_micro_usd), 0) - coalesce(sum(upstream_micro_usd), 0)
      as margin_micro_usd,
    case
      when coalesce(sum(billed_micro_usd), 0) = 0 then 0
      else round(
        100.0 * (sum(billed_micro_usd) - sum(upstream_micro_usd))
              / sum(billed_micro_usd), 2)
    end as margin_pct
  from public.usage_events
  where created_at >= now() - (p_days || ' days')::interval
    and status_code < 400
    and billed_micro_usd > 0
  group by product, model_slug
  order by margin_micro_usd asc;
$$;

revoke all on function public.margin_report(integer) from public, anon, authenticated;

-- check_margins references margin_report's shape, so it is recreated alongside.
create or replace function public.check_margins()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r       record;
  v_count integer := 0;
begin
  for r in
    select * from public.margin_report(1)
     where margin_pct < 5 and requests >= 10
  loop
    perform pgmq.send('notifications', jsonb_build_object(
      'type',               'margin_alert',
      'product',            r.product,
      'model',              r.model_slug,
      'margin_pct',         r.margin_pct,
      'requests',           r.requests,
      'billed_micro_usd',   r.billed_micro_usd,
      'upstream_micro_usd', r.upstream_micro_usd
    ));
    v_count := v_count + 1;
  end loop;

  return v_count;
end $$;

revoke all on function public.check_margins() from public, anon, authenticated;
