-- =============================================================================
-- 0001_init.sql — core schema
--
-- Money is stored as BIGINT micro-USD (1e-6 USD) everywhere. Never float.
-- =============================================================================

-- gen_random_uuid() is core in PostgreSQL 13+, so no extension is required for
-- primary keys. pgcrypto is requested only as a convenience for ad-hoc use; no
-- migration depends on it, which keeps the schema portable to any Postgres.
create extension if not exists "pgcrypto";

-- ----------------------------------------------------------------- accounts
-- One billing container. Separate from auth.users so an account can later gain
-- multiple members without migrating the billing relationships.
create table public.accounts (
  id                    uuid primary key default gen_random_uuid(),
  owner_id              uuid not null references auth.users(id) on delete cascade,
  name                  text not null default 'Personal',
  balance_micro_usd     bigint not null default 0,
  -- Signup credit, tracked separately so real revenue is never conflated with
  -- promotional spend in reporting.
  lifetime_topup_micro_usd bigint not null default 0,
  lifetime_spend_micro_usd bigint not null default 0,
  -- Allows balance to go slightly negative so an in-flight streaming request is
  -- never truncated mid-sentence over a fraction of a cent.
  overdraft_limit_micro_usd bigint not null default 10000,
  status                text not null default 'active'
                          check (status in ('active','suspended','closed')),
  -- BYO-key mode: when set, we sign requests with the customer's own Bedrock
  -- credentials and bill a flat platform fee rather than per token.
  byo_aws_access_key_id  text,
  byo_aws_secret_key     text,
  byo_aws_region         text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create index accounts_owner_id_idx on public.accounts(owner_id);

-- ----------------------------------------------------------------- api_keys
-- We store ONLY a SHA-256 hash of the key. The plaintext is shown exactly once
-- at creation and is unrecoverable afterwards, so a database breach cannot be
-- used to make Bedrock calls.
create table public.api_keys (
  id                 uuid primary key default gen_random_uuid(),
  account_id         uuid not null references public.accounts(id) on delete cascade,
  name               text not null default 'Default key',
  key_hash           text not null unique,
  -- For display: "sk_live_a1b2...wxyz"
  key_prefix         text not null,
  key_last4          text not null,
  -- Empty array = all models allowed. Otherwise an allowlist of catalog slugs.
  allowed_models     text[] not null default '{}',
  -- Hard spend ceiling for this key, independent of account balance. Lets a
  -- customer hand a key to a contractor without exposing the whole balance.
  spend_cap_micro_usd bigint,
  spent_micro_usd    bigint not null default 0,
  rpm_limit          integer not null default 120,
  status             text not null default 'active'
                       check (status in ('active','revoked')),
  last_used_at       timestamptz,
  created_at         timestamptz not null default now(),
  revoked_at         timestamptz
);

create index api_keys_account_id_idx on public.api_keys(account_id);
create index api_keys_hash_idx on public.api_keys(key_hash) where status = 'active';

-- ------------------------------------------------------------------- models
-- Pricing lives in the DB, not in application code, so an AWS price change is a
-- single UPDATE rather than a redeploy of the worker.
create table public.models (
  slug               text primary key,
  bedrock_id         text not null,
  display_name       text not null,
  provider           text not null,
  api                text not null default 'converse' check (api in ('converse','invoke')),
  modality           text not null default 'text' check (modality in ('text','image','embedding')),
  capabilities       text[] not null default '{}',
  context_window     integer not null default 0,
  max_output_tokens  integer not null default 0,
  -- Raw AWS on-demand USD per 1M tokens.
  input_per_1m       numeric(12,6) not null,
  output_per_1m      numeric(12,6) not null default 0,
  cache_read_per_1m  numeric(12,6),
  cache_write_per_1m numeric(12,6),
  intelligence       smallint not null default 3,
  speed              smallint not null default 3,
  tasks              text[] not null default '{}',
  description        text not null default '',
  enabled            boolean not null default true,
  created_at         timestamptz not null default now()
);

-- -------------------------------------------------------------- usage_events
-- Append-only request log. Drives analytics and is the audit trail behind every
-- ledger debit.
create table public.usage_events (
  id                    bigserial primary key,
  account_id            uuid not null references public.accounts(id) on delete cascade,
  api_key_id            uuid references public.api_keys(id) on delete set null,
  model_slug            text not null,
  endpoint              text not null default 'chat.completions',
  input_tokens          integer not null default 0,
  output_tokens         integer not null default 0,
  cache_read_tokens     integer not null default 0,
  cache_write_tokens    integer not null default 0,
  upstream_micro_usd    bigint not null default 0,
  billed_micro_usd      bigint not null default 0,
  latency_ms            integer not null default 0,
  -- Time to first streamed token; the metric users actually feel.
  ttft_ms               integer,
  status_code           integer not null default 200,
  error_code            text,
  streamed              boolean not null default false,
  cache_hit             boolean not null default false,
  request_id            text,
  created_at            timestamptz not null default now()
);

create index usage_events_account_created_idx
  on public.usage_events(account_id, created_at desc);
create index usage_events_key_created_idx
  on public.usage_events(api_key_id, created_at desc);
create index usage_events_model_idx on public.usage_events(model_slug, created_at desc);

-- ------------------------------------------------------------ ledger_entries
-- Every movement of money. The account balance is a cached aggregate of this
-- table; the ledger is the source of truth for disputes and reconciliation.
create table public.ledger_entries (
  id              bigserial primary key,
  account_id      uuid not null references public.accounts(id) on delete cascade,
  kind            text not null
                    check (kind in ('topup','usage','grant','refund','adjustment','fee')),
  -- Signed: positive credits the account, negative debits it.
  amount_micro_usd bigint not null,
  balance_after   bigint not null,
  reference       text,
  description     text not null default '',
  metadata        jsonb not null default '{}',
  created_at      timestamptz not null default now()
);

create index ledger_account_created_idx
  on public.ledger_entries(account_id, created_at desc);

-- ----------------------------------------------------------------- payments
create table public.payments (
  id                     uuid primary key default gen_random_uuid(),
  account_id             uuid not null references public.accounts(id) on delete cascade,
  provider               text not null default 'pesapal',
  -- Our id, sent to Pesapal as merchant_reference. Unique so IPN retries can't
  -- double-credit.
  merchant_reference     text not null unique,
  order_tracking_id      text unique,
  amount                 numeric(14,2) not null,
  currency               text not null default 'KES',
  -- Credits to grant on success. Locked in at checkout so later FX moves don't
  -- change what the customer was quoted.
  credit_micro_usd       bigint not null,
  fx_rate                numeric(14,6) not null,
  status                 text not null default 'pending'
                           check (status in ('pending','completed','failed','reversed','invalid')),
  -- Guards against crediting the same payment twice.
  credited_at            timestamptz,
  payment_method         text,
  confirmation_code      text,
  raw_status             jsonb,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create index payments_account_idx on public.payments(account_id, created_at desc);

-- --------------------------------------------------------------- updated_at
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

create trigger accounts_touch before update on public.accounts
  for each row execute function public.touch_updated_at();
create trigger payments_touch before update on public.payments
  for each row execute function public.touch_updated_at();

-- ------------------------------------------- auto-provision account on signup
-- Giving every new user a small credit lets them test the API before paying,
-- which is the single biggest driver of developer activation.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account_id uuid;
  v_grant      bigint := 250000; -- $0.25 free credit
begin
  insert into public.accounts (owner_id, name, balance_micro_usd, status)
  values (new.id, 'Personal', v_grant, 'active')
  returning id into v_account_id;

  insert into public.ledger_entries
    (account_id, kind, amount_micro_usd, balance_after, description)
  values
    (v_account_id, 'grant', v_grant, v_grant, 'Welcome credit');

  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
