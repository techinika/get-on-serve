-- =============================================================================
-- 0005_internal_auth.sql
--
-- Lets the Next.js app invoke the gateway on behalf of a signed-in user for the
-- in-dashboard playground.
--
-- The alternative designs are all worse:
--   * Shipping a real API key to the browser would expose a long-lived
--     credential to anyone with devtools.
--   * Storing playground keys in plaintext would defeat the point of hashing.
--   * Reimplementing inference inside Next.js would duplicate the translation,
--     metering and rate-limiting logic that already lives in the worker.
--
-- So the web app authenticates the session itself, then calls the gateway with
-- a shared internal secret plus an account id. Playground traffic is then
-- metered, rate limited and billed exactly like API traffic.
-- =============================================================================

create or replace function public.gw_authenticate_account(p_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  select jsonb_build_object(
    -- No api_keys row is involved, so usage is attributed to the account with a
    -- null key. usage_events.api_key_id is nullable for exactly this case.
    'key_id',             null,
    'account_id',         a.id,
    'account_status',     a.status,
    'key_status',         'active',
    'allowed_models',     '{}'::text[],
    -- Tighter than an API key's default: the playground is interactive, so a
    -- human cannot legitimately exceed this, and it caps the blast radius if
    -- the internal secret ever leaks.
    'rpm_limit',          30,
    'spend_cap_micro_usd', null,
    'spent_micro_usd',    0,
    'balance_micro_usd',  a.balance_micro_usd,
    'overdraft_limit_micro_usd', a.overdraft_limit_micro_usd,
    'byo_access_key_id',  a.byo_aws_access_key_id,
    'byo_secret_key',     a.byo_aws_secret_key,
    'byo_region',         a.byo_aws_region
  )
  into v
  from public.accounts a
  where a.id = p_account_id
    and a.status = 'active'
  limit 1;

  return v;
end $$;

revoke all on function public.gw_authenticate_account(uuid)
  from public, anon, authenticated;

-- api_key_id is already nullable, but make the intent explicit for anyone
-- reading the schema later.
comment on column public.usage_events.api_key_id is
  'Null for playground/dashboard traffic, which is authenticated by session rather than by API key.';
