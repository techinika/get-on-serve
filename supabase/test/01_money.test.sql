-- Verifies that money arithmetic, pre-authorisation and idempotency behave
-- correctly, executed against real Postgres. Run after the migrations.
\set ON_ERROR_STOP on
\pset pager off

create or replace function assert_eq(label text, got anyelement, want anyelement)
returns void language plpgsql as $$
begin
  if got is not distinct from want then
    raise notice '  PASS  % (%)', label, got;
  else
    raise exception 'FAIL  %: got %, want %', label, got, want;
  end if;
end $$;

-- ---------------------------------------------------------------- fixtures
insert into auth.users (id, email)
values ('11111111-1111-1111-1111-111111111111', 'dev@example.com');

-- handle_new_user() should have provisioned an account with the configured grant.
do $$
declare v_bal bigint; v_cnt int;
begin
  select balance_micro_usd into v_bal from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';
  perform assert_eq('signup grant applied', v_bal, 250000::bigint);

  select count(*) into v_cnt from public.ledger_entries where kind = 'grant';
  perform assert_eq('grant written to ledger', v_cnt, 1);
end $$;

-- A key whose hash we control, so gw_authorize_request can be exercised.
insert into public.api_keys (account_id, name, key_hash, key_prefix, key_last4)
select id, 'test', 'deadbeef', 'sk_live_dead', 'beef'
  from public.accounts where owner_id = '11111111-1111-1111-1111-111111111111';

\echo ''
\echo '-- calc_request_cost --'
do $$
declare c record;
begin
  -- Sonnet at 3.00 in / 15.00 out: 1000*3 + 500*15 = 10500 micro-USD upstream.
  select * into c from public.calc_request_cost('claude-sonnet-4-5', 1000, 500);
  perform assert_eq('upstream exact', c.upstream_micro_usd, 10500::bigint);
  -- 20% markup -> 12600.
  perform assert_eq('markup applied', c.billed_micro_usd, 12600::bigint);
  perform assert_eq('markup recorded', c.markup_applied, 1.20::numeric);

  -- A tiny Nova Micro call must hit the floor, not round to zero.
  select * into c from public.calc_request_cost('nova-micro', 10, 5);
  perform assert_eq('floor enforced on tiny request', c.billed_micro_usd, 1000::bigint);

  -- Anthropic models carry prompt-cache pricing (read = 0.1x input), so a cache
  -- read on a 3.00/1M model bills at 0.30/1M.
  select * into c from public.calc_request_cost('claude-sonnet-4-5', 0, 0, 1000, 0);
  perform assert_eq('cache read billed at cache rate', c.upstream_micro_usd, 300::bigint);

  -- A cache WRITE costs MORE than plain input (1.25x), which is why the gateway
  -- refuses to cache short prefixes.
  select * into c from public.calc_request_cost('claude-sonnet-4-5', 0, 0, 0, 1000);
  perform assert_eq('cache write costs a premium', c.upstream_micro_usd, 3750::bigint);

  -- A cache hit never touched Bedrock, so it is free.
  select * into c from public.calc_request_cost('claude-sonnet-4-5', 1000, 500, 0, 0, true);
  perform assert_eq('cache hit is free', c.billed_micro_usd, 0::bigint);
  perform assert_eq('cache hit source tagged', c.billed_source, 'cache_hit');

  -- An unknown model must never have a price invented for it.
  select * into c from public.calc_request_cost('no-such-model', 1000, 500);
  perform assert_eq('unknown model charges nothing', c.billed_micro_usd, 0::bigint);
  perform assert_eq('unknown model flagged', c.billed_source, 'error');
end $$;

\echo ''
\echo '-- markup changes take effect without redeploy --'
do $$
declare c record;
begin
  update public.pricing_config set markup = 1.50 where id = true;
  select * into c from public.calc_request_cost('claude-sonnet-4-5', 1000, 500);
  perform assert_eq('new markup applied immediately', c.billed_micro_usd, 15750::bigint);
  update public.pricing_config set markup = 1.20 where id = true;
end $$;

\echo ''
\echo '-- gw_record_usage: debit, ledger, idempotency --'
do $$
declare
  v_acct uuid; v_key uuid; r jsonb; v_bal bigint; v_cnt int;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';
  select id into v_key from public.api_keys where key_hash = 'deadbeef';

  r := public.gw_record_usage(
    v_acct, v_key, 'claude-sonnet-4-5', 'chat.completions',
    1000, 500, 0, 0, 1200, 300, 200, null, true, false, 'req-001'
  );
  perform assert_eq('billed computed by db', (r->>'billed_micro_usd')::bigint, 12600::bigint);
  perform assert_eq('balance debited', (r->>'balance_micro_usd')::bigint, (250000 - 12600)::bigint);

  -- Replaying the same request id must not charge twice.
  r := public.gw_record_usage(
    v_acct, v_key, 'claude-sonnet-4-5', 'chat.completions',
    1000, 500, 0, 0, 1200, 300, 200, null, true, false, 'req-001'
  );
  perform assert_eq('duplicate detected', (r->>'duplicate')::boolean, true);
  perform assert_eq('duplicate not charged', (r->>'billed_micro_usd')::bigint, 0::bigint);

  select balance_micro_usd into v_bal from public.accounts where id = v_acct;
  perform assert_eq('balance unchanged after replay', v_bal, (250000 - 12600)::bigint);

  -- Failed upstream calls are logged but never billed.
  r := public.gw_record_usage(
    v_acct, v_key, 'claude-sonnet-4-5', 'chat.completions',
    0, 0, 0, 0, 80, null, 429, 'ThrottlingException', false, false, 'req-002'
  );
  perform assert_eq('error not billed', (r->>'billed_micro_usd')::bigint, 0::bigint);
  perform assert_eq('error source tagged', r->>'source', 'error');

  select balance_micro_usd into v_bal from public.accounts where id = v_acct;
  perform assert_eq('balance untouched by error', v_bal, (250000 - 12600)::bigint);

  -- Key spend counter must track the account debit.
  select spent_micro_usd into v_bal from public.api_keys where id = v_key;
  perform assert_eq('key spend tracked', v_bal, 12600::bigint);

  -- One ledger row per real charge, and none for the free/failed ones.
  select count(*) into v_cnt from public.ledger_entries where kind = 'usage';
  perform assert_eq('exactly one usage ledger entry', v_cnt, 1);

  -- Ledger must reconcile against the account balance.
  select sum(amount_micro_usd) into v_bal from public.ledger_entries where account_id = v_acct;
  select balance_micro_usd into v_cnt from public.accounts where id = v_acct;
  perform assert_eq('ledger sum equals balance', v_bal, v_cnt::bigint);
end $$;

\echo ''
\echo '-- gw_authorize_request --'
do $$
declare r jsonb; v_acct uuid;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  r := public.gw_authorize_request('deadbeef', 'claude-sonnet-4-5', 1024, 500);
  perform assert_eq('valid key authorised', (r->>'ok')::boolean, true);
  perform assert_eq('bedrock id resolved', r->'model'->>'bedrock_id',
                    'us.anthropic.claude-sonnet-4-5-20250929-v1:0');
  perform assert_eq('balance returned live', (r->>'balance_micro_usd')::bigint,
                    (250000 - 12600)::bigint);

  r := public.gw_authorize_request('wronghash', 'claude-sonnet-4-5', 100, 10);
  perform assert_eq('bad key rejected', r->>'reason', 'invalid_key');

  r := public.gw_authorize_request('deadbeef', 'no-such-model', 100, 10);
  perform assert_eq('unknown model rejected', r->>'reason', 'model_not_found');

  -- Allowlist enforcement.
  update public.api_keys set allowed_models = '{nova-micro}' where key_hash = 'deadbeef';
  r := public.gw_authorize_request('deadbeef', 'claude-sonnet-4-5', 100, 10);
  perform assert_eq('model outside allowlist rejected', r->>'reason', 'model_not_allowed');
  r := public.gw_authorize_request('deadbeef', 'nova-micro', 100, 10);
  perform assert_eq('model inside allowlist allowed', (r->>'ok')::boolean, true);
  update public.api_keys set allowed_models = '{}' where key_hash = 'deadbeef';

  -- Spend cap.
  update public.api_keys set spend_cap_micro_usd = 1000 where key_hash = 'deadbeef';
  r := public.gw_authorize_request('deadbeef', 'nova-micro', 100, 10);
  perform assert_eq('spend cap enforced', r->>'reason', 'spend_cap_reached');
  update public.api_keys set spend_cap_micro_usd = null where key_hash = 'deadbeef';

  -- Drained balance must refuse an expensive request...
  update public.accounts set balance_micro_usd = 0 where id = v_acct;
  r := public.gw_authorize_request('deadbeef', 'claude-opus-4-1', 32000, 1000);
  perform assert_eq('drained balance refused', r->>'reason', 'insufficient_credit');

  -- ...and a suspended account must be refused regardless of balance.
  update public.accounts set balance_micro_usd = 250000, status = 'suspended' where id = v_acct;
  r := public.gw_authorize_request('deadbeef', 'nova-micro', 100, 10);
  perform assert_eq('suspended account refused', r->>'reason', 'account_suspended');
  update public.accounts set status = 'active' where id = v_acct;

  -- A disabled model must be refused exactly like an unknown one. Toggled here
  -- rather than relying on catalog state, so the assertion survives future
  -- reseeds.
  update public.models set enabled = false where slug = 'nova-micro';
  r := public.gw_authorize_request('deadbeef', 'nova-micro', 100, 10);
  perform assert_eq('disabled model rejected', r->>'reason', 'model_not_found');
  update public.models set enabled = true where slug = 'nova-micro';

  -- Deprecated models, by contrast, MUST keep working. That is the whole point
  -- of deprecating rather than deleting: a customer with a hardcoded slug keeps
  -- running while new integrations never see it.
  update public.models set deprecated = true where slug = 'nova-micro';
  r := public.gw_authorize_request('deadbeef', 'nova-micro', 100, 10);
  perform assert_eq('deprecated model still resolves', (r->>'ok')::boolean, true);

  -- ...but it must be absent from the public catalog.
  perform assert_eq('deprecated model hidden from listing',
    (select count(*) from public.model_pricing where slug = 'nova-micro'), 0::bigint);
  update public.models set deprecated = false where slug = 'nova-micro';

  -- Session-authenticated playground path: no key hash, account id instead.
  r := public.gw_authorize_request(null, 'nova-micro', 100, 10, v_acct);
  perform assert_eq('playground path authorised', (r->>'ok')::boolean, true);
  perform assert_eq('playground has no key id', r->>'key_id', null);
  perform assert_eq('playground rate limit tighter', (r->>'rpm_limit')::int, 30);
end $$;

\echo ''
\echo '-- credit_payment idempotency --'
do $$
declare v_acct uuid; r jsonb; v_bal bigint;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  insert into public.payments
    (account_id, merchant_reference, amount, currency, credit_micro_usd, fx_rate)
  values (v_acct, 'AIA-TEST-1', 1295.00, 'KES', 10000000, 129.5);

  r := public.credit_payment('AIA-TEST-1', 'otid-1', 'completed', 'MpesaKE', 'ABC123', '{}'::jsonb);
  perform assert_eq('payment credited', (r->>'credited')::bigint, 10000000::bigint);

  select balance_micro_usd into v_bal from public.accounts where id = v_acct;
  perform assert_eq('balance increased', v_bal, (250000 + 10000000)::bigint);

  -- Pesapal retries IPNs; a second call must be a no-op, not a second credit.
  r := public.credit_payment('AIA-TEST-1', 'otid-1', 'completed', 'MpesaKE', 'ABC123', '{}'::jsonb);
  perform assert_eq('replay blocked', r->>'reason', 'already_credited');

  select balance_micro_usd into v_bal from public.accounts where id = v_acct;
  perform assert_eq('no double credit', v_bal, (250000 + 10000000)::bigint);

  -- A failed payment must not credit anything.
  insert into public.payments
    (account_id, merchant_reference, amount, currency, credit_micro_usd, fx_rate)
  values (v_acct, 'AIA-TEST-2', 647.50, 'KES', 5000000, 129.5);
  r := public.credit_payment('AIA-TEST-2', 'otid-2', 'failed', null, null, '{}'::jsonb);
  perform assert_eq('failed payment not credited', r->>'reason', 'not_completed');

  select balance_micro_usd into v_bal from public.accounts where id = v_acct;
  perform assert_eq('balance unchanged on failure', v_bal, (250000 + 10000000)::bigint);
end $$;

\echo ''
\echo '-- retail pricing view hides the markup --'
do $$
declare v_in numeric; v_cols int;
begin
  select input_per_1m into v_in from public.model_pricing where slug = 'claude-sonnet-4-5';
  perform assert_eq('retail price includes markup', v_in, 3.600000::numeric);

  select count(*) into v_cols from information_schema.columns
   where table_name = 'model_pricing' and column_name = 'markup';
  perform assert_eq('markup not exposed in view', v_cols, 0);
end $$;

\echo ''
\echo 'ALL DATABASE TESTS PASSED'
