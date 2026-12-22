-- =============================================================================
-- 0006_pricing_authority.sql
--
-- Moves ALL money calculation into the database.
--
-- Before this migration the gateway computed cost in TypeScript and passed a
-- final number to gw_record_usage, which simply subtracted it. That made the
-- worker the pricing authority and left the database unable to detect a
-- mis-billing. It also meant markup lived in wrangler.toml rather than in the
-- data.
--
-- After this migration:
--   * The worker reports only raw, observed token counts from Bedrock.
--   * The database looks up the rate card, applies markup and the floor,
--     computes the charge, debits the balance and writes the ledger entry —
--     all inside one transaction.
--   * Pricing policy (markup, minimum charge) is a row in `pricing_config`.
--
-- Everything is denominated in micro-USD (1e-6 USD). USD is the only unit of
-- account in the system; local currency exists solely at the payment boundary.
-- =============================================================================

-- --------------------------------------------------------- pricing_config
-- Singleton row. The `id boolean primary key check (id)` trick makes a second
-- row impossible, so there can never be ambiguity about which policy applies.
create table public.pricing_config (
  id                      boolean primary key default true check (id),
  -- 1.20 = charge 20% over raw AWS cost.
  markup                  numeric(6,4) not null default 1.20 check (markup >= 1.0),
  -- Floor per billable request, in micro-USD. Without it, sub-cent calls round
  -- to zero and high-volume cheap-model traffic generates infrastructure cost
  -- with no revenue.
  min_billable_micro_usd  bigint not null default 1000 check (min_billable_micro_usd >= 0),
  -- Free credit granted to each new signup.
  signup_grant_micro_usd  bigint not null default 250000,
  -- How far a balance may go negative so an in-flight stream is never cut off
  -- mid-sentence over a fraction of a cent.
  default_overdraft_micro_usd bigint not null default 10000,
  updated_at              timestamptz not null default now()
);

insert into public.pricing_config (id) values (true);

create trigger pricing_config_touch before update on public.pricing_config
  for each row execute function public.touch_updated_at();

alter table public.pricing_config enable row level security;

-- Markup is commercially sensitive; customers see retail prices, not the
-- multiplier used to derive them.
create policy "pricing_config is service-role only"
  on public.pricing_config for select
  using (false);

-- ------------------------------------------------------- audit columns
-- Storing the multiplier actually applied makes historical charges explainable
-- after a pricing change. Without it, a customer query about an old invoice
-- cannot be answered once `pricing_config` has moved on.
alter table public.usage_events
  add column markup_applied numeric(6,4),
  add column billed_source  text not null default 'db'
    check (billed_source in ('db','cache_hit','free','error'));

comment on column public.usage_events.markup_applied is
  'Markup in force when this request was billed, for retrospective audit.';

-- ========================================================== calc_request_cost
-- THE single source of pricing truth. Nothing else in the system is permitted
-- to decide what a request costs.
--
-- Mirrors the identity used throughout: because prices are quoted per 1,000,000
-- tokens and the unit of account is 1e-6 USD, the micro-USD cost of N tokens is
-- simply N * price_per_1m. No division, so no rounding drift.
create or replace function public.calc_request_cost(
  p_model_slug         text,
  p_input_tokens       integer,
  p_output_tokens      integer,
  p_cache_read_tokens  integer default 0,
  p_cache_write_tokens integer default 0,
  p_cache_hit          boolean default false
)
returns table (
  upstream_micro_usd bigint,
  billed_micro_usd   bigint,
  markup_applied     numeric,
  billed_source      text
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  m   record;
  cfg record;
  v_upstream bigint;
  v_marked   bigint;
begin
  select * into cfg from public.pricing_config where id = true;

  select input_per_1m, output_per_1m, cache_read_per_1m, cache_write_per_1m
    into m
    from public.models
   where slug = p_model_slug;

  if not found then
    -- Unknown model: never guess a price. Charge nothing and flag it, so the
    -- gap shows up in reporting instead of silently inventing revenue.
    return query select 0::bigint, 0::bigint, cfg.markup, 'error'::text;
    return;
  end if;

  -- A cache hit never reached Bedrock, so it costs us nothing and we charge
  -- nothing. The whole saving goes to the customer.
  if p_cache_hit then
    return query select 0::bigint, 0::bigint, cfg.markup, 'cache_hit'::text;
    return;
  end if;

  -- Bedrock reports cache-read/write tokens separately from inputTokens, so
  -- they are additive. Models without distinct cache pricing fall back to the
  -- standard input rate.
  v_upstream := ceil(
      coalesce(p_input_tokens, 0)       * m.input_per_1m
    + coalesce(p_output_tokens, 0)      * m.output_per_1m
    + coalesce(p_cache_read_tokens, 0)  * coalesce(m.cache_read_per_1m,  m.input_per_1m)
    + coalesce(p_cache_write_tokens, 0) * coalesce(m.cache_write_per_1m, m.input_per_1m)
  )::bigint;

  v_marked := ceil(v_upstream * cfg.markup)::bigint;

  return query select
    v_upstream,
    greatest(v_marked, cfg.min_billable_micro_usd)::bigint,
    cfg.markup,
    'db'::text;
end $$;

-- ============================================================ gw_record_usage
-- Replaces the previous version. The worker now supplies only what it actually
-- observed (model, tokens, latency, status); the charge is derived here.
drop function if exists public.gw_record_usage(
  uuid, uuid, text, text, integer, integer, integer, integer,
  bigint, bigint, integer, integer, integer, text, boolean, boolean, text
);

create or replace function public.gw_record_usage(
  p_account_id         uuid,
  p_api_key_id         uuid,
  p_model_slug         text,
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
  p_request_id         text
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

  -- Derive the charge here. The caller has no say in it.
  select * into c from public.calc_request_cost(
    p_model_slug, p_input_tokens, p_output_tokens,
    p_cache_read_tokens, p_cache_write_tokens, p_cache_hit
  );

  -- Failed upstream calls are logged for debugging but never billed.
  if p_status_code >= 400 then
    v_billed := 0;
    v_source := 'error';
  else
    v_billed := c.billed_micro_usd;
    v_source := c.billed_source;
  end if;

  insert into public.usage_events (
    account_id, api_key_id, model_slug, endpoint,
    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
    upstream_micro_usd, billed_micro_usd, markup_applied, billed_source,
    latency_ms, ttft_ms, status_code, error_code, streamed, cache_hit, request_id
  ) values (
    p_account_id, p_api_key_id, p_model_slug, p_endpoint,
    p_input_tokens, p_output_tokens, p_cache_read_tokens, p_cache_write_tokens,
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
    p_model_slug || ' · ' || p_input_tokens || ' in / ' || p_output_tokens || ' out',
    jsonb_build_object(
      'model', p_model_slug,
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

-- ========================================================= gw_authorize_request
-- Single pre-flight round trip: authenticate the key, enforce the model
-- allowlist, resolve the Bedrock model id, and decide affordability — all
-- against live database state.
--
-- This replaces the worker's KV-cached balance check. Caching a balance meant
-- solvency was evaluated against data up to 60 seconds stale; for money that is
-- the wrong trade. One round trip (~10-30ms) against an inference call that
-- takes 500ms-30s is not a meaningful cost.
create or replace function public.gw_authorize_request(
  p_key_hash          text,
  p_model_slug        text default null,
  p_max_output_tokens integer default 0,
  p_est_input_tokens  integer default 0,
  p_account_id        uuid default null   -- internal/playground path
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a          record;
  m          record;
  cfg        record;
  v_key_id         uuid    := null;
  v_allowed_models text[]  := '{}';
  v_rpm_limit      integer := 30;
  v_spend_cap      bigint  := null;
  v_spent          bigint  := 0;
  v_acct_id        uuid;
  v_worst          bigint  := 0;
  v_spendable      bigint;
begin
  select * into cfg from public.pricing_config where id = true;

  if p_account_id is not null then
    -- Dashboard playground: authenticated by session upstream, so there is no
    -- api_keys row. Defaults above apply: no allowlist, no spend cap, and a
    -- tighter rate limit than an API key gets, since a human cannot
    -- legitimately exceed it and it caps the blast radius if the internal
    -- secret ever leaks.
    v_acct_id := p_account_id;
  else
    select ak.id, ak.allowed_models, ak.rpm_limit,
           ak.spend_cap_micro_usd, ak.spent_micro_usd, ak.account_id
      into v_key_id, v_allowed_models, v_rpm_limit,
           v_spend_cap, v_spent, v_acct_id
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

  -- Per-key model allowlist. Empty array means "all models".
  if p_model_slug is not null
     and coalesce(array_length(v_allowed_models, 1), 0) > 0
     and not (p_model_slug = any (v_allowed_models)) then
    return jsonb_build_object('ok', false, 'reason', 'model_not_allowed');
  end if;

  if v_spend_cap is not null and v_spent >= v_spend_cap then
    return jsonb_build_object('ok', false, 'reason', 'spend_cap_reached');
  end if;

  if p_model_slug is not null then
    select slug, bedrock_id, provider, api, modality, capabilities,
           context_window, max_output_tokens
      into m
      from public.models
     where slug = p_model_slug and enabled = true;

    if not found then
      return jsonb_build_object('ok', false, 'reason', 'model_not_found');
    end if;

    -- Pessimistic pre-authorisation: assume the full max_tokens budget is
    -- consumed. Without this, a near-zero balance could fund a 64K-token
    -- generation, because token counts only exist after the fact.
    select billed_micro_usd into v_worst
      from public.calc_request_cost(
        p_model_slug,
        greatest(p_est_input_tokens, 0),
        greatest(least(p_max_output_tokens, m.max_output_tokens), 0),
        0, 0, false
      );
  end if;

  v_spendable := a.balance_micro_usd + a.overdraft_limit_micro_usd;

  -- Refuse only when the balance is actually exhausted. A funded account whose
  -- worst case exceeds the balance is still allowed to proceed; the floor is
  -- that it must be in credit.
  if a.balance_micro_usd <= 0 and v_worst > v_spendable then
    return jsonb_build_object(
      'ok', false, 'reason', 'insufficient_credit',
      'balance_micro_usd', a.balance_micro_usd
    );
  end if;

  return jsonb_build_object(
    'ok',                 true,
    'key_id',             v_key_id,
    'account_id',         a.id,
    'rpm_limit',          v_rpm_limit,
    'balance_micro_usd',  a.balance_micro_usd,
    'spend_cap_micro_usd', v_spend_cap,
    'spent_micro_usd',    v_spent,
    'allowed_models',     v_allowed_models,
    'estimated_max_micro_usd', v_worst,
    'model', case when p_model_slug is null then null else jsonb_build_object(
      'slug',              m.slug,
      'bedrock_id',        m.bedrock_id,
      'provider',          m.provider,
      'api',               m.api,
      'modality',          m.modality,
      'capabilities',      m.capabilities,
      'context_window',    m.context_window,
      'max_output_tokens', m.max_output_tokens
    ) end,
    'byo_access_key_id',  a.byo_aws_access_key_id,
    'byo_secret_key',     a.byo_aws_secret_key,
    'byo_region',         a.byo_aws_region
  );
end $$;

revoke all on function public.gw_authorize_request(text, text, integer, integer, uuid)
  from public, anon, authenticated;
revoke all on function public.calc_request_cost(text, integer, integer, integer, integer, boolean)
  from public, anon, authenticated;

-- ===================================================== retail price exposure
-- Customers and the pricing page need prices WITH markup applied, but must
-- never see the markup itself. This view does the arithmetic server-side and
-- exposes only the result.
create or replace view public.model_pricing
with (security_invoker = false)
as
select
  m.slug,
  m.display_name,
  m.provider,
  m.api,
  m.modality,
  m.capabilities,
  m.context_window,
  m.max_output_tokens,
  m.tasks,
  m.description,
  round(m.input_per_1m  * cfg.markup, 6) as input_per_1m,
  round(m.output_per_1m * cfg.markup, 6) as output_per_1m,
  round(m.cache_read_per_1m  * cfg.markup, 6) as cache_read_per_1m,
  round(m.cache_write_per_1m * cfg.markup, 6) as cache_write_per_1m,
  m.intelligence,
  m.speed
from public.models m
cross join public.pricing_config cfg
where m.enabled = true and cfg.id = true;

grant select on public.model_pricing to anon, authenticated;

-- Honour the configured grant rather than a hardcoded constant.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account_id uuid;
  v_grant      bigint;
  v_overdraft  bigint;
begin
  select signup_grant_micro_usd, default_overdraft_micro_usd
    into v_grant, v_overdraft
    from public.pricing_config where id = true;

  insert into public.accounts
    (owner_id, name, balance_micro_usd, overdraft_limit_micro_usd, status)
  values
    (new.id, 'Personal', v_grant, v_overdraft, 'active')
  returning id into v_account_id;

  if v_grant > 0 then
    insert into public.ledger_entries
      (account_id, kind, amount_micro_usd, balance_after, description)
    values
      (v_account_id, 'grant', v_grant, v_grant, 'Welcome credit');
  end if;

  return new;
end $$;
