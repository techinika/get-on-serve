-- =============================================================================
-- 0010_caching_guardrails_limits.sql
--
-- Four additions, in rough order of consequence:
--
--   1. GUARDRAILS. Every request runs through OUR AWS account, and there was no
--      content filtering of any kind. One user generating prohibited content
--      can get the whole account suspended, taking every customer down at once.
--      A platform-wide Bedrock Guardrail is applied server-side, so it cannot
--      be prompt-injected away.
--
--   2. PROMPT CACHING. The schema already priced cache reads and the billing
--      function already handled them, but nothing ever asked Bedrock to cache.
--      Those columns were permanently zero. Enabling it cuts the cost of a
--      repeated system prompt by roughly 90%.
--
--   3. TOKEN-PER-MINUTE LIMITS. Rate limiting was requests-per-minute only,
--      while Bedrock quotas are enforced in tokens per minute. One customer
--      sending 200K-context requests at a modest RPM can exhaust the
--      account-wide quota and throttle everybody else.
--
--   4. MARGIN REPORTING. billed_micro_usd and upstream_micro_usd were recorded
--      per request but never compared. If AWS raises a price and the models
--      table is not updated, we sell below cost and nothing notices.
-- =============================================================================

-- ========================================================== 1. guardrails
alter table public.app_settings
  add column if not exists guardrail_id      text,
  add column if not exists guardrail_version text not null default 'DRAFT',
  -- Off until a guardrail is actually created in the AWS console; sending an
  -- unknown identifier makes Bedrock reject every request.
  add column if not exists guardrail_enabled boolean not null default false;

comment on column public.app_settings.guardrail_id is
  'Bedrock Guardrail identifier applied to all platform-credential traffic. '
  'BYO-key accounts are excluded: they run on their own AWS account, so the '
  'risk and the choice are theirs.';

-- ====================================================== 2. prompt caching
alter table public.models
  add column if not exists supports_prompt_cache boolean not null default false;

comment on column public.models.supports_prompt_cache is
  'Whether Bedrock accepts a cachePoint for this model. Independent of whether '
  'cache pricing is populated — a model can be cacheable before we know its rates.';

-- Anthropic models support prompt caching on Bedrock. Pricing follows the
-- published ratio: a cache WRITE costs 1.25x base input, a cache READ 0.1x.
-- VERIFY against https://aws.amazon.com/bedrock/pricing/ before relying on the
-- margin these imply.
update public.models
   set supports_prompt_cache = true,
       cache_write_per_1m    = round(input_per_1m * 1.25, 6),
       cache_read_per_1m     = round(input_per_1m * 0.10, 6)
 where provider = 'anthropic'
   and modality = 'text';

-- Opt-in per account. Caching is not free: a cache write costs MORE than a
-- normal input token, so it only pays off when the prefix is long and reused.
-- The translation layer additionally refuses to cache short prompts.
alter table public.accounts
  add column if not exists prompt_cache_enabled boolean not null default true;

comment on column public.accounts.prompt_cache_enabled is
  'Opt out if a workload has long but never-repeated system prompts, where a '
  'cache write would be paid for and never read back.';

-- ========================================================== 3. TPM limits
alter table public.api_keys
  add column if not exists tpm_limit integer not null default 200000;

comment on column public.api_keys.tpm_limit is
  'Tokens per minute. Bedrock quotas are token-based, so an RPM-only limit does '
  'not prevent one key from exhausting account-wide capacity.';

-- ===================================================== 4. margin reporting
-- Per-model revenue vs upstream cost. The headline number to watch is
-- margin_pct going negative, which means an AWS price rose and `models` is stale.
create or replace function public.margin_report(p_days integer default 7)
returns table (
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
  group by model_slug
  order by margin_micro_usd asc;   -- worst margin first
$$;

revoke all on function public.margin_report(integer) from public, anon, authenticated;

-- Raises an alert when a model is selling at or below cost. Thin margin is a
-- pricing error, and the only other symptom is a slowly shrinking bank balance.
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
     -- Alert below 5%: the configured markup is 20%, so anything near zero
     -- means the rate card is wrong, not merely tight.
     where margin_pct < 5 and requests >= 10
  loop
    perform pgmq.send('notifications', jsonb_build_object(
      'type',               'margin_alert',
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

select cron.schedule(
  'check-margins',
  '15 4 * * *',
  $$
    select public.check_margins();
    select public.trigger_maintenance('/api/cron/notifications');
  $$
);

-- ============================================ gw_authorize_request refresh
-- Returns the new per-request configuration so the worker still needs exactly
-- one pre-flight round trip.
create or replace function public.gw_authorize_request(
  p_key_hash          text,
  p_model_slug        text default null,
  p_max_output_tokens integer default 0,
  p_est_input_tokens  integer default 0,
  p_account_id        uuid default null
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
    v_acct_id := p_account_id;
  else
    select ak.id, ak.allowed_models, ak.rpm_limit, ak.tpm_limit,
           ak.spend_cap_micro_usd, ak.spent_micro_usd, ak.account_id
      into v_key_id, v_allowed_models, v_rpm_limit, v_tpm_limit,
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
    -- Guardrails protect OUR account, so they do not apply to BYO-key traffic
    -- running on the customer's own credentials.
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
    'byo_access_key_id',  a.byo_aws_access_key_id,
    'byo_secret_key',     a.byo_aws_secret_key,
    'byo_region',         a.byo_aws_region
  );
end $$;

revoke all on function public.gw_authorize_request(text, text, integer, integer, uuid)
  from public, anon, authenticated;

-- ===================================================== model_pricing refresh
-- Expose the caching flag so the catalog cache (used for fallback routing and
-- the public /v1/models listing) carries it.
--
-- CREATE OR REPLACE VIEW can only APPEND columns, so this goes last rather than
-- next to the other model metadata where it logically belongs.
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
  m.speed,
  m.requires_inference_profile,
  m.supports_prompt_cache
from public.models m
cross join public.pricing_config cfg
where m.enabled = true and cfg.id = true;

grant select on public.model_pricing to anon, authenticated;
