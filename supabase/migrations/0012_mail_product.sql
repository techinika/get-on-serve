-- =============================================================================
-- 0012_mail_product.sql
--
-- Turns Serve into a two-product platform: `ai` (Bedrock inference) and `mail`
-- (SES transactional email).
--
-- WHAT IS SHARED, AND WHY
-- Credit, ledger, payments, API keys, rate limiting and the cron/queue
-- machinery are all product-agnostic already. One balance funds both products,
-- which is the point: a customer tops up once and spends it wherever. Splitting
-- balances per product would double the top-up friction for no benefit.
--
-- WHAT DIVERGES
-- Pricing. Inference bills per token; email bills per message plus per byte of
-- payload. Rather than contort calc_request_cost into something generic, each
-- product gets its own small, independently testable pricing function, and
-- gw_record_usage dispatches between them. The invariant that matters — only
-- the database may decide what something costs — is preserved either way.
--
-- PER-PRODUCT MARKUP
-- A 20% markup is right for inference, where the absolute amounts are large
-- enough for a percentage to mean something. It is wrong for email: SES costs
-- $0.10 per 1,000 messages, so 20% earns $0.02 per thousand. Meanwhile Resend
-- charges ~$0.40 and Postmark ~$1.50 per thousand. Email therefore carries its
-- own multiplier, which still undercuts the market while earning a real margin.
--
-- KEY SCOPING
-- API keys gain a product scope. Without it, an email key leaked in a client
-- app could be used to burn inference credit — the expensive product — which is
-- a far worse outcome than the leak itself.
-- =============================================================================

-- ============================================================ product enum
-- A table rather than a Postgres enum: adding a product should be an INSERT,
-- and ALTER TYPE ... ADD VALUE cannot run inside a transaction, which would
-- break the single-transaction migration runner.
create table public.products (
  key         text primary key check (key in ('ai', 'mail')),
  name        text not null,
  description text not null default '',
  enabled     boolean not null default true,
  created_at  timestamptz not null default now()
);

insert into public.products (key, name, description) values
  ('ai',   'AI',   'Chat completions and embeddings across every major model.'),
  ('mail', 'Mail', 'Transactional email delivery with your own verified domain.');

alter table public.products enable row level security;
create policy "products are public"
  on public.products for select to anon, authenticated using (enabled);

-- ====================================================== per-product markup
alter table public.pricing_config
  -- Email is priced as a multiple, not a percentage. 3.0 over SES's
  -- $0.10/1,000 lands at $0.30/1,000 — roughly 25% below Resend.
  add column if not exists mail_markup numeric(6,4) not null default 3.0
    check (mail_markup >= 1.0);

comment on column public.pricing_config.markup is
  'Markup for the `ai` product. Email uses mail_markup — a percentage is '
  'meaningless at SES per-message prices.';

-- =================================================== account product opt-in
-- Flags rather than a single exclusive choice: the requirement is that a
-- customer can switch or use both, and a one-of-two choice at signup would
-- need a migration path built on top of it.
alter table public.accounts
  add column if not exists ai_enabled   boolean not null default true,
  add column if not exists mail_enabled boolean not null default false;

comment on column public.accounts.mail_enabled is
  'Mail is off by default. Sending requires a verified domain, so enabling it '
  'without one would only produce confusing failures.';

-- ========================================================== key scoping
alter table public.api_keys
  add column if not exists scopes text[] not null default '{ai}';

comment on column public.api_keys.scopes is
  'Products this key may use. A mail key must not be able to spend credit on '
  'inference, which costs orders of magnitude more per call.';

-- Existing keys predate the mail product and are AI-only.
update public.api_keys set scopes = '{ai}' where scopes = '{}';

-- ======================================================= mail rate card
-- Separate from `models` because the billing dimensions differ: messages and
-- bytes rather than input and output tokens.
create table public.mail_rates (
  key                text primary key,
  name               text not null,
  -- Raw AWS SES cost. VERIFY at https://aws.amazon.com/ses/pricing/
  cost_per_1k        numeric(12,6) not null,
  -- SES charges separately for attachment payload beyond the message itself.
  cost_per_gb        numeric(12,6) not null default 0,
  description        text not null default '',
  enabled            boolean not null default true,
  created_at         timestamptz not null default now()
);

insert into public.mail_rates (key, name, cost_per_1k, cost_per_gb, description) values
  ('transactional', 'Transactional email', 0.10, 0.12,
   'Outbound email via SES. Billed per message plus payload.');

alter table public.mail_rates enable row level security;
create policy "mail_rates are service-role only"
  on public.mail_rates for select using (false);

-- Retail view, markup applied in SQL so neither the worker nor the web app
-- multiplies anything — same contract as model_pricing.
create or replace view public.mail_pricing as
select
  r.key,
  r.name,
  r.description,
  round(r.cost_per_1k * cfg.mail_markup, 6) as price_per_1k,
  round(r.cost_per_gb * cfg.mail_markup, 6) as price_per_gb
from public.mail_rates r
cross join public.pricing_config cfg
where r.enabled and cfg.id = true;

grant select on public.mail_pricing to anon, authenticated;

-- ================================================= sender identities
-- A domain or address verified with SES, owned by one account.
--
-- Verification is mandatory and is the whole reason mail is off by default:
-- letting an account send from an unverified domain would both fail at SES and
-- invite spoofing of other people's domains.
create table public.sender_identities (
  id              uuid primary key default gen_random_uuid(),
  account_id      uuid not null references public.accounts(id) on delete cascade,
  -- "example.com" for a domain, "noreply@example.com" for a single address.
  identity        text not null,
  kind            text not null check (kind in ('domain', 'email')),
  status          text not null default 'pending'
                    check (status in ('pending', 'verified', 'failed')),
  -- DKIM CNAME records the customer must publish, returned by SES at creation.
  dkim_tokens     text[] not null default '{}',
  verified_at     timestamptz,
  last_checked_at timestamptz,
  created_at      timestamptz not null default now(),
  -- The same domain must not be claimable by two accounts, or one tenant could
  -- hijack another's sending identity.
  unique (identity)
);

create index sender_identities_account_idx on public.sender_identities(account_id);

alter table public.sender_identities enable row level security;

create policy "read own identities"
  on public.sender_identities for select
  using (public.owns_account(account_id));

-- Created and mutated only through the server, which must call SES in step.
create policy "delete own identities"
  on public.sender_identities for delete
  using (public.owns_account(account_id));

-- ================================================== usage_events: product dim
alter table public.usage_events
  add column if not exists product text not null default 'ai'
    check (product in ('ai', 'mail')),
  -- Mail dimensions. Null for AI rows.
  add column if not exists message_count integer,
  add column if not exists payload_bytes bigint,
  add column if not exists recipient_count integer;

comment on column public.usage_events.product is
  'Which product served this request. model_slug carries the rate key for both: '
  'a model slug for ai, a mail_rates key for mail.';

create index usage_events_product_idx
  on public.usage_events(account_id, product, created_at desc);

-- ========================================================= calc_mail_cost
-- The single source of pricing truth for mail, mirroring calc_request_cost.
create or replace function public.calc_mail_cost(
  p_rate_key      text,
  p_message_count integer,
  p_payload_bytes bigint default 0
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
  r   record;
  cfg record;
  v_upstream bigint;
  v_marked   bigint;
begin
  select * into cfg from public.pricing_config where id = true;

  select cost_per_1k, cost_per_gb into r
    from public.mail_rates
   where key = p_rate_key and enabled;

  if not found then
    -- Never invent a price for an unknown rate key.
    return query select 0::bigint, 0::bigint, cfg.mail_markup, 'error'::text;
    return;
  end if;

  -- Cost in micro-USD. cost_per_1k is dollars per 1,000 messages, so one
  -- message costs cost_per_1k/1000 dollars = cost_per_1k * 1000 micro-USD.
  v_upstream := ceil(
      coalesce(p_message_count, 0) * r.cost_per_1k * 1000
    + (coalesce(p_payload_bytes, 0)::numeric / 1073741824.0) * r.cost_per_gb * 1000000
  )::bigint;

  v_marked := ceil(v_upstream * cfg.mail_markup)::bigint;

  -- NOTE: deliberately no minimum-charge floor here. The AI floor exists
  -- because a single sub-cent inference call still consumes a worker
  -- invocation and a database write. Applying a $0.001 floor per EMAIL would
  -- make us 10x more expensive than SES and kill the product. Mail revenue
  -- comes from volume at a healthy multiple instead.
  return query select
    v_upstream,
    greatest(v_marked, 0)::bigint,
    cfg.mail_markup,
    'db'::text;
end $$;

revoke all on function public.calc_mail_cost(text, integer, bigint)
  from public, anon, authenticated;
