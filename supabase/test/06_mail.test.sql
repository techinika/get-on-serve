-- Covers 0012/0013: mail pricing, product gating, key scoping, shared ledger.
\set ON_ERROR_STOP on
\pset pager off

\echo ''
\echo '-- mail pricing --'
do $$
declare c record;
begin
  -- SES is $0.10 per 1,000 messages, so one message costs 100 micro-USD
  -- upstream. At the 3x mail markup that bills at 300.
  select * into c from public.calc_mail_cost('transactional', 1, 0);
  perform assert_eq('single message upstream cost', c.upstream_micro_usd, 100::bigint);
  perform assert_eq('single message billed at 3x', c.billed_micro_usd, 300::bigint);
  perform assert_eq('mail markup recorded', c.markup_applied, 3.0::numeric);

  -- 1,000 messages = $0.10 upstream = 100_000 micro-USD.
  select * into c from public.calc_mail_cost('transactional', 1000, 0);
  perform assert_eq('1k messages upstream', c.upstream_micro_usd, 100000::bigint);
  perform assert_eq('1k messages billed', c.billed_micro_usd, 300000::bigint);

  -- Retail must undercut Resend (~$0.40/1k) while beating SES cost.
  perform assert_eq('retail undercuts the market',
                    c.billed_micro_usd < 400000, true);
  perform assert_eq('retail exceeds upstream cost',
                    c.billed_micro_usd > c.upstream_micro_usd, true);

  -- Payload is billed per GB on top of the per-message charge.
  select * into c from public.calc_mail_cost('transactional', 1, 1073741824);
  perform assert_eq('1GB payload adds the per-GB charge',
                    c.upstream_micro_usd, 120100::bigint);

  -- An unknown rate key must never have a price invented for it.
  select * into c from public.calc_mail_cost('no-such-rate', 100, 0);
  perform assert_eq('unknown rate charges nothing', c.billed_micro_usd, 0::bigint);
  perform assert_eq('unknown rate flagged', c.billed_source, 'error');
end $$;

\echo ''
\echo '-- no minimum-charge floor on mail --'
do $$
declare c record;
begin
  -- The AI floor ($0.001/request) exists because each inference call costs us a
  -- worker invocation and a DB write. Applying it per EMAIL would make us 10x
  -- more expensive than SES and kill the product.
  select * into c from public.calc_mail_cost('transactional', 1, 0);
  perform assert_eq('one email costs well under the AI floor',
                    c.billed_micro_usd < 1000, true);
end $$;

\echo ''
\echo '-- product gating --'
do $$
declare r jsonb; v_acct uuid;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- Mail is off by default: sending without a verified domain would only
  -- produce confusing failures.
  r := public.gw_authorize_request('deadbeef', null, 0, 0, null, 'mail');
  perform assert_eq('mail disabled by default', r->>'reason', 'product_not_enabled');

  update public.accounts set mail_enabled = true where id = v_acct;

  -- Still refused: the key is scoped to ai only.
  r := public.gw_authorize_request('deadbeef', null, 0, 0, null, 'mail');
  perform assert_eq('ai-scoped key refused for mail', r->>'reason', 'product_not_in_scope');

  -- This is the security boundary that matters: a leaked mail key must not be
  -- able to spend credit on inference, which costs orders of magnitude more.
  update public.api_keys set scopes = '{mail}' where key_hash = 'deadbeef';
  r := public.gw_authorize_request('deadbeef', 'claude-sonnet-4-5', 1024, 500, null, 'ai');
  perform assert_eq('mail-scoped key refused for ai', r->>'reason', 'product_not_in_scope');

  r := public.gw_authorize_request('deadbeef', null, 0, 0, null, 'mail');
  perform assert_eq('mail-scoped key allowed for mail', (r->>'ok')::boolean, true);
  perform assert_eq('product echoed back', r->>'product', 'mail');

  -- Both scopes: both products work on one key.
  update public.api_keys set scopes = '{ai,mail}' where key_hash = 'deadbeef';
  r := public.gw_authorize_request('deadbeef', 'claude-sonnet-4-5', 1024, 500, null, 'ai');
  perform assert_eq('dual-scope key allowed for ai', (r->>'ok')::boolean, true);
  r := public.gw_authorize_request('deadbeef', null, 0, 0, null, 'mail');
  perform assert_eq('dual-scope key allowed for mail', (r->>'ok')::boolean, true);
end $$;

\echo ''
\echo '-- sender identities --'
do $$
declare r jsonb; v_acct uuid;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  r := public.gw_authorize_request('deadbeef', null, 0, 0, null, 'mail');
  perform assert_eq('no identities before verification',
                    jsonb_array_length(r->'sender_identities'), 0);

  -- Pending identities must NOT authorise sending; only verified ones.
  insert into public.sender_identities (account_id, identity, kind, status)
  values (v_acct, 'pending.example.com', 'domain', 'pending');
  r := public.gw_authorize_request('deadbeef', null, 0, 0, null, 'mail');
  perform assert_eq('pending identity not returned',
                    jsonb_array_length(r->'sender_identities'), 0);

  insert into public.sender_identities (account_id, identity, kind, status, verified_at)
  values (v_acct, 'example.com', 'domain', 'verified', now());
  r := public.gw_authorize_request('deadbeef', null, 0, 0, null, 'mail');
  perform assert_eq('verified identity returned',
                    r->'sender_identities'->>0, 'example.com');
end $$;

\echo ''
\echo '-- a domain cannot be claimed twice --'
do $$
declare v_user uuid; v_other uuid; v_blocked boolean := false;
begin
  v_user := gen_random_uuid();
  insert into auth.users (id, email) values (v_user, 'rival@example.com');
  select id into v_other from public.accounts where owner_id = v_user;

  -- Without the unique constraint one tenant could claim another's domain and
  -- send mail as them.
  begin
    insert into public.sender_identities (account_id, identity, kind, status)
    values (v_other, 'example.com', 'domain', 'pending');
  exception when unique_violation then
    v_blocked := true;
  end;
  perform assert_eq('domain hijack blocked', v_blocked, true);
end $$;

\echo ''
\echo '-- mail usage bills through the shared ledger --'
do $$
declare
  v_acct uuid; v_key uuid; r jsonb;
  v_bal_before bigint; v_bal_after bigint;
  v_ledger_delta bigint;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';
  select id into v_key from public.api_keys where key_hash = 'deadbeef';

  select balance_micro_usd into v_bal_before from public.accounts where id = v_acct;

  r := public.gw_record_usage(
    v_acct, v_key, 'transactional', 'emails.send',
    0, 0, 0, 0, 120, null, 200, null, false, false, 'mail-req-1',
    'mail', 1, 2048, 3
  );

  -- 1 message = 100 micro-USD, plus 2048 bytes of payload at $0.12/GB = 0.23.
  -- The total is rounded UP so a charge is never understated, giving 101
  -- upstream and 303 at the 3x markup. The per-byte component is deliberately
  -- tiny — payload only matters at attachment scale.
  perform assert_eq('mail billed by the db', (r->>'billed_micro_usd')::bigint, 303::bigint);

  select balance_micro_usd into v_bal_after from public.accounts where id = v_acct;
  perform assert_eq('one balance funds both products',
                    v_bal_before - v_bal_after, 303::bigint);

  -- Same ledger, same reconciliation guarantee as inference.
  select amount_micro_usd into v_ledger_delta
    from public.ledger_entries where reference = 'mail-req-1';
  perform assert_eq('mail writes a ledger entry', v_ledger_delta, -303::bigint);

  -- Idempotency applies across products.
  r := public.gw_record_usage(
    v_acct, v_key, 'transactional', 'emails.send',
    0, 0, 0, 0, 120, null, 200, null, false, false, 'mail-req-1',
    'mail', 1, 2048, 3
  );
  perform assert_eq('mail replay not double-charged', (r->>'duplicate')::boolean, true);

  -- Failed sends are logged but never billed.
  r := public.gw_record_usage(
    v_acct, v_key, 'transactional', 'emails.send',
    0, 0, 0, 0, 80, null, 400, 'MessageRejected', false, false, 'mail-req-2',
    'mail', 0, 512, 1
  );
  perform assert_eq('failed send not billed', (r->>'billed_micro_usd')::bigint, 0::bigint);

  -- The mail dimensions must actually be recorded, not silently dropped.
  perform assert_eq('recipient count stored',
    (select recipient_count from public.usage_events where request_id = 'mail-req-1'), 3);
  perform assert_eq('payload bytes stored',
    (select payload_bytes from public.usage_events where request_id = 'mail-req-1'), 2048::bigint);
  perform assert_eq('product recorded',
    (select product from public.usage_events where request_id = 'mail-req-1'), 'mail');
end $$;

\echo ''
\echo '-- margin report splits by product --'
do $$
declare v_found_mail boolean := false; r record;
begin
  for r in select * from public.margin_report(1) loop
    if r.product = 'mail' then
      v_found_mail := true;
      -- 3x markup means two-thirds of mail revenue is margin.
      perform assert_eq('mail margin is healthy', r.margin_pct > 60, true);
    end if;
  end loop;
  perform assert_eq('mail appears in the margin report', v_found_mail, true);
end $$;

\echo ''
\echo 'ALL MAIL PRODUCT TESTS PASSED'

\echo ''
\echo '-- identity management RPCs --'
do $$
declare v_acct uuid; v_other uuid; v_user uuid; r jsonb; row record;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- Create.
  r := public.gw_create_identity(v_acct, 'new.example.net', 'domain',
                                 '{tok1,tok2,tok3}', 'pending');
  perform assert_eq('identity created', (r->>'ok')::boolean, true);
  perform assert_eq('dkim tokens stored',
    (select array_length(dkim_tokens, 1) from public.sender_identities
      where identity = 'new.example.net'), 3);

  -- Re-adding your own identity refreshes tokens instead of erroring: SES
  -- reissues DKIM tokens when an identity is recreated.
  r := public.gw_create_identity(v_acct, 'new.example.net', 'domain',
                                 '{new1,new2,new3}', 'pending');
  perform assert_eq('re-add refreshes tokens', (r->>'ok')::boolean, true);
  perform assert_eq('tokens replaced',
    (select dkim_tokens[1] from public.sender_identities
      where identity = 'new.example.net'), 'new1');

  -- Another account must not be able to claim it.
  v_user := gen_random_uuid();
  insert into auth.users (id, email) values (v_user, 'thief@example.com');
  select id into v_other from public.accounts where owner_id = v_user;

  r := public.gw_create_identity(v_other, 'new.example.net', 'domain', '{x}', 'pending');
  perform assert_eq('cross-account claim refused', (r->>'ok')::boolean, false);
  perform assert_eq('claim refusal reason', r->>'reason', 'claimed_by_another_account');

  -- Status transition sets verified_at once.
  perform public.gw_set_identity_status(v_acct, 'new.example.net', 'verified', null);
  select verified_at, status into row from public.sender_identities
   where identity = 'new.example.net';
  perform assert_eq('verified_at set on transition', row.verified_at is not null, true);
  perform assert_eq('status is verified', row.status, 'verified');

  -- A re-check must not overwrite the original verification timestamp.
  declare v_first timestamptz;
  begin
    select verified_at into v_first from public.sender_identities
     where identity = 'new.example.net';
    perform pg_sleep(0.01);
    perform public.gw_set_identity_status(v_acct, 'new.example.net', 'verified', null);
    perform assert_eq('verified_at not overwritten',
      (select verified_at from public.sender_identities where identity = 'new.example.net'),
      v_first);
  end;

  -- Reverting to pending clears it, so a lapsed domain cannot look verified.
  perform public.gw_set_identity_status(v_acct, 'new.example.net', 'pending', null);
  perform assert_eq('verified_at cleared on revert',
    (select verified_at from public.sender_identities where identity = 'new.example.net'),
    null::timestamptz);
end $$;

\echo ''
\echo '-- pending identity sweep --'
do $$
declare v_acct uuid; v_count int; m record;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- Just-checked identities are skipped: DNS will not have changed and each
  -- check costs an SES API call.
  update public.sender_identities set last_checked_at = now()
   where account_id = v_acct;
  v_count := public.enqueue_pending_identities();
  perform assert_eq('recently-checked identities skipped', v_count, 0);

  -- Stale pending identities are queued.
  update public.sender_identities
     set last_checked_at = now() - interval '2 hours', status = 'pending'
   where identity = 'new.example.net';
  v_count := public.enqueue_pending_identities();
  perform assert_eq('stale pending identity queued', v_count > 0, true);

  select * into m from public.queue_read('identity_verify', 30, 5);
  perform assert_eq('queued payload carries identity',
                    m.message->>'identity' is not null, true);
  perform pgmq.delete('identity_verify', m.msg_id);

  -- Abandoned identities stop being polled forever.
  update public.sender_identities
     set created_at = now() - interval '30 days',
         last_checked_at = now() - interval '2 hours'
   where identity = 'new.example.net';
  update public.sender_identities set status = 'verified'
   where identity <> 'new.example.net' and account_id = v_acct;
  v_count := public.enqueue_pending_identities();
  perform assert_eq('abandoned identity not polled', v_count, 0);
end $$;

\echo ''
\echo '-- notification helper --'
do $$
declare v_acct uuid; v_id bigint; m record; v_raised boolean := false;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  v_id := public.queue_send_notification('identity_verified', v_acct,
                                         jsonb_build_object('identity', 'x.example.com'));
  perform assert_eq('notification queued', v_id is not null, true);

  select * into m from public.queue_read('notifications', 30, 5);
  perform assert_eq('notification type', m.message->>'type', 'identity_verified');
  perform assert_eq('notification carries email', m.message->>'email', 'dev@example.com');
  perform assert_eq('payload merged', m.message->>'identity', 'x.example.com');
  perform pgmq.delete('notifications', m.msg_id);

  -- The type whitelist stops a compromised route flooding the queue.
  begin
    perform public.queue_send_notification('arbitrary_spam', v_acct, '{}');
  exception when others then
    v_raised := true;
  end;
  perform assert_eq('unknown notification type rejected', v_raised, true);
end $$;

\echo ''
\echo 'ALL IDENTITY TESTS PASSED'
