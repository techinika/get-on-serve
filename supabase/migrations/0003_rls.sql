-- =============================================================================
-- 0003_rls.sql — row level security
--
-- The gateway worker uses the service role and bypasses all of this. These
-- policies exist so the browser can query Supabase directly with the anon key
-- and still only ever see its own data.
-- =============================================================================

alter table public.accounts       enable row level security;
alter table public.api_keys       enable row level security;
alter table public.usage_events   enable row level security;
alter table public.ledger_entries enable row level security;
alter table public.payments       enable row level security;
alter table public.models         enable row level security;

-- Helper: does the current JWT own this account?
create or replace function public.owns_account(p_account_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.accounts
     where id = p_account_id and owner_id = auth.uid()
  );
$$;

-- ----------------------------------------------------------------- accounts
create policy "read own account"
  on public.accounts for select
  using (owner_id = auth.uid());

create policy "update own account"
  on public.accounts for update
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- Balance must only ever change via the ledger RPCs, never by a direct client
-- UPDATE. Without this, a user could set their own balance from the browser.
revoke update (
  balance_micro_usd,
  lifetime_topup_micro_usd,
  lifetime_spend_micro_usd,
  overdraft_limit_micro_usd,
  status,
  owner_id
) on public.accounts from authenticated;

-- The BYO secret is write-only from the client's perspective.
revoke select (byo_aws_secret_key) on public.accounts from authenticated, anon;

-- ----------------------------------------------------------------- api_keys
create policy "read own keys"
  on public.api_keys for select
  using (public.owns_account(account_id));

-- Creation goes through a server route that generates and hashes the key, so
-- clients get no INSERT policy at all. They may only revoke.
create policy "update own keys"
  on public.api_keys for update
  using (public.owns_account(account_id))
  with check (public.owns_account(account_id));

create policy "delete own keys"
  on public.api_keys for delete
  using (public.owns_account(account_id));

-- Defence in depth: the hash is not a usable credential, but there is no reason
-- to ever ship it to a browser.
revoke select (key_hash) on public.api_keys from authenticated, anon;
revoke update (key_hash, account_id, spent_micro_usd) on public.api_keys from authenticated;

-- ------------------------------------------------- read-only history tables
create policy "read own usage"
  on public.usage_events for select
  using (public.owns_account(account_id));

create policy "read own ledger"
  on public.ledger_entries for select
  using (public.owns_account(account_id));

create policy "read own payments"
  on public.payments for select
  using (public.owns_account(account_id));

-- ------------------------------------------------------------------- models
-- The catalog is public: the pricing page and model picker need it before login.
create policy "models are public"
  on public.models for select
  to anon, authenticated
  using (enabled = true);

-- --------------------------------------------------------- function grants
-- Gateway RPCs are service-role only. Exposing gw_authenticate_key to anon
-- would turn it into a key-validation oracle.
revoke all on function public.gw_authenticate_key(text) from public, anon, authenticated;
revoke all on function public.gw_record_usage(
  uuid, uuid, text, text, integer, integer, integer, integer,
  bigint, bigint, integer, integer, integer, text, boolean, boolean, text
) from public, anon, authenticated;
revoke all on function public.credit_payment(text, text, text, text, text, jsonb)
  from public, anon, authenticated;

grant execute on function public.usage_summary(uuid, integer) to authenticated;
