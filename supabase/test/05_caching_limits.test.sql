-- Covers migration 0010: guardrails, prompt caching, TPM limits, margin report.
\set ON_ERROR_STOP on
\pset pager off

\echo ''
\echo '-- prompt cache pricing seeded --'
do $$
declare v_count int;
begin
  select count(*) into v_count from public.models
   where provider = 'anthropic' and modality = 'text'
     and supports_prompt_cache and cache_read_per_1m is not null;
  perform assert_eq('anthropic text models are cacheable', v_count > 0, true);

  -- Read must be cheaper than input, write more expensive. Getting these the
  -- wrong way round would silently invert the economics of caching.
  select count(*) into v_count from public.models
   where supports_prompt_cache
     and (cache_read_per_1m >= input_per_1m or cache_write_per_1m <= input_per_1m);
  perform assert_eq('cache read cheap, write premium', v_count, 0);
end $$;

\echo ''
\echo '-- authorize returns the new per-request config --'
do $$
declare r jsonb; v_acct uuid;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  r := public.gw_authorize_request('deadbeef', 'claude-sonnet-4-5', 1024, 500);
  perform assert_eq('tpm limit returned', (r->>'tpm_limit')::int > 0, true);
  perform assert_eq('prompt cache flag returned', (r->>'prompt_cache')::boolean, true);
  perform assert_eq('model advertises cache support',
                    (r->'model'->>'supports_prompt_cache')::boolean, true);

  -- Guardrails are off until one is configured; sending an unknown identifier
  -- would make Bedrock reject every request.
  perform assert_eq('no guardrail while disabled', r->>'guardrail', null);

  update public.app_settings
     set guardrail_id = 'gr-test123', guardrail_version = '1', guardrail_enabled = true
   where id = true;

  r := public.gw_authorize_request('deadbeef', 'claude-sonnet-4-5', 1024, 500);
  perform assert_eq('guardrail returned once enabled', r->'guardrail'->>'id', 'gr-test123');
  perform assert_eq('guardrail version returned', r->'guardrail'->>'version', '1');

  -- BYO-key traffic runs on the customer's own AWS account, so our guardrail
  -- neither applies nor should be advertised.
  update public.accounts
     set byo_aws_access_key_id = 'AKIAIOSFODNN7EXAMPLE',
         byo_aws_secret_key = 'secret', byo_aws_region = 'eu-west-1'
   where id = v_acct;
  r := public.gw_authorize_request('deadbeef', 'claude-sonnet-4-5', 1024, 500);
  perform assert_eq('guardrail skipped for BYO-key', r->>'guardrail', null);
  perform assert_eq('byo credentials returned', r->>'byo_access_key_id', 'AKIAIOSFODNN7EXAMPLE');

  update public.accounts
     set byo_aws_access_key_id = null, byo_aws_secret_key = null, byo_aws_region = null
   where id = v_acct;

  -- Account-level opt-out must reach the gateway.
  update public.accounts set prompt_cache_enabled = false where id = v_acct;
  r := public.gw_authorize_request('deadbeef', 'claude-sonnet-4-5', 1024, 500);
  perform assert_eq('cache opt-out propagates', (r->>'prompt_cache')::boolean, false);
  update public.accounts set prompt_cache_enabled = true where id = v_acct;
end $$;

\echo ''
\echo '-- tpm limit is configurable per key --'
do $$
declare r jsonb;
begin
  update public.api_keys set tpm_limit = 50000 where key_hash = 'deadbeef';
  r := public.gw_authorize_request('deadbeef', 'claude-sonnet-4-5', 100, 10);
  perform assert_eq('custom tpm limit returned', (r->>'tpm_limit')::int, 50000);
  update public.api_keys set tpm_limit = 200000 where key_hash = 'deadbeef';
end $$;

\echo ''
\echo '-- margin report --'
do $$
declare v_acct uuid; r record; v_found boolean := false;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- A healthy request: billed well above upstream cost.
  insert into public.usage_events
    (account_id, model_slug, endpoint, input_tokens, output_tokens,
     upstream_micro_usd, billed_micro_usd, latency_ms, status_code, request_id)
  values (v_acct, 'margin-healthy', 'chat.completions', 1000, 500,
          10000, 12000, 200, 200, 'margin-ok');

  -- A request sold BELOW cost, which is what happens when AWS raises a price
  -- and the models table is not updated.
  insert into public.usage_events
    (account_id, model_slug, endpoint, input_tokens, output_tokens,
     upstream_micro_usd, billed_micro_usd, latency_ms, status_code, request_id)
  values (v_acct, 'margin-underwater', 'chat.completions', 1000, 500,
          20000, 12000, 200, 200, 'margin-bad');

  for r in select * from public.margin_report(1) loop
    if r.model_slug = 'margin-healthy' then
      perform assert_eq('healthy margin computed', r.margin_micro_usd, 2000::bigint);
      perform assert_eq('healthy margin pct', round(r.margin_pct), 17::numeric);
    end if;
    if r.model_slug = 'margin-underwater' then
      perform assert_eq('negative margin detected', r.margin_micro_usd < 0, true);
      v_found := true;
    end if;
  end loop;
  perform assert_eq('underwater model appears in report', v_found, true);

  -- Worst margin must sort first so an operator sees the problem immediately.
  select * into r from public.margin_report(1) limit 1;
  perform assert_eq('worst margin sorts first', r.model_slug, 'margin-underwater');

  -- Errors are never billed, so they must not distort the margin numbers.
  insert into public.usage_events
    (account_id, model_slug, endpoint, upstream_micro_usd, billed_micro_usd,
     latency_ms, status_code, request_id)
  values (v_acct, 'margin-healthy', 'chat.completions', 0, 0, 50, 429, 'margin-err');
  select * into r from public.margin_report(1) where model_slug = 'margin-healthy';
  perform assert_eq('failed requests excluded from margin', r.requests, 1::bigint);
end $$;

\echo ''
\echo '-- margin alerting --'
do $$
declare v_acct uuid; v_count int; m record;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- check_margins only alerts at >= 10 requests, so a single underwater row
  -- should not page anyone. Top it up past the threshold.
  for i in 1..12 loop
    insert into public.usage_events
      (account_id, model_slug, endpoint, input_tokens, output_tokens,
       upstream_micro_usd, billed_micro_usd, latency_ms, status_code, request_id)
    values (v_acct, 'margin-underwater', 'chat.completions', 100, 50,
            20000, 12000, 200, 200, 'margin-bulk-' || i);
  end loop;

  v_count := public.check_margins();
  perform assert_eq('margin alert raised', v_count > 0, true);

  select * into m from public.queue_read('notifications', 30, 10);
  perform assert_eq('alert is a margin_alert', m.message->>'type', 'margin_alert');
  perform assert_eq('alert names the model', m.message->>'model', 'margin-underwater');
  perform pgmq.delete('notifications', m.msg_id);
end $$;

\echo ''
\echo 'ALL CACHING / GUARDRAIL / LIMIT TESTS PASSED'
