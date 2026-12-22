-- Verifies the USD-only billing invariants added in 0008.
-- Runs after 01_money.test.sql, so the account fixture already exists.
\set ON_ERROR_STOP on
\pset pager off

\echo ''
\echo '-- USD defaults --'
do $$
declare v_acct uuid; p record;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- Insert without specifying currency or fx_rate at all.
  insert into public.payments
    (account_id, merchant_reference, amount, credit_micro_usd)
  values (v_acct, 'AIA-USD-DEFAULT', 25.00, 25000000);

  select currency, fx_rate into p from public.payments
   where merchant_reference = 'AIA-USD-DEFAULT';

  perform assert_eq('currency defaults to USD', p.currency, 'USD');
  perform assert_eq('fx_rate defaults to 1', p.fx_rate, 1::numeric);
end $$;

\echo ''
\echo '-- credit must equal amount for USD payments --'
do $$
declare v_acct uuid; v_rejected boolean := false;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- Paying $10 but crediting $7 is exactly the silent-loss bug the constraint
  -- exists to prevent.
  begin
    insert into public.payments
      (account_id, merchant_reference, amount, currency, credit_micro_usd, fx_rate)
    values (v_acct, 'AIA-USD-MISMATCH', 10.00, 'USD', 7000000, 1);
  exception when check_violation then
    v_rejected := true;
  end;

  perform assert_eq('mismatched USD credit rejected', v_rejected, true);
end $$;

\echo ''
\echo '-- fractional amounts round consistently --'
do $$
declare v_acct uuid; v_ok boolean := true;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- 9.99 USD must equal 9_990_000 micro-USD exactly; a float-based conversion
  -- would land on 9989999.999... and trip the constraint.
  begin
    insert into public.payments
      (account_id, merchant_reference, amount, currency, credit_micro_usd, fx_rate)
    values (v_acct, 'AIA-USD-CENTS', 9.99, 'USD', 9990000, 1);
  exception when check_violation then
    v_ok := false;
  end;

  perform assert_eq('cent-precision amount accepted', v_ok, true);
end $$;

\echo ''
\echo '-- a USD payment credits exactly what was charged --'
do $$
declare
  v_acct          uuid;
  v_bal_before    bigint;
  v_bal_after     bigint;
  v_ledger_before bigint;
  v_ledger_after  bigint;
  r               jsonb;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  select balance_micro_usd into v_bal_before from public.accounts where id = v_acct;
  select coalesce(sum(amount_micro_usd), 0) into v_ledger_before
    from public.ledger_entries where account_id = v_acct;

  insert into public.payments
    (account_id, merchant_reference, amount, currency, credit_micro_usd, fx_rate)
  values (v_acct, 'AIA-USD-FLOW', 50.00, 'USD', 50000000, 1);

  r := public.credit_payment('AIA-USD-FLOW', 'otid-usd', 'completed',
                             'Visa', 'CONF-USD', '{}'::jsonb);

  select balance_micro_usd into v_bal_after from public.accounts where id = v_acct;
  select coalesce(sum(amount_micro_usd), 0) into v_ledger_after
    from public.ledger_entries where account_id = v_acct;

  perform assert_eq('credited the full amount', (r->>'credited')::bigint, 50000000::bigint);
  perform assert_eq('balance rose by exactly $50', v_bal_after - v_bal_before, 50000000::bigint);

  -- Delta, not absolute: earlier tests set up scenarios by UPDATE-ing the
  -- balance directly, which intentionally bypasses the ledger. What must hold
  -- is that this payment moved both by the same amount.
  perform assert_eq('ledger delta matches balance delta',
                    v_ledger_after - v_ledger_before, v_bal_after - v_bal_before);
end $$;

\echo ''
\echo '-- historical non-USD rows remain valid --'
do $$
declare v_acct uuid; v_ok boolean := true;
begin
  select id into v_acct from public.accounts
   where owner_id = '11111111-1111-1111-1111-111111111111';

  -- The constraint is scoped to USD so pre-existing KES rows, where credit
  -- legitimately differs from the charged amount, still insert cleanly.
  begin
    insert into public.payments
      (account_id, merchant_reference, amount, currency, credit_micro_usd, fx_rate)
    values (v_acct, 'AIA-LEGACY-KES', 1295.00, 'KES', 10000000, 129.5);
  exception when check_violation then
    v_ok := false;
  end;

  perform assert_eq('legacy non-USD row accepted', v_ok, true);
end $$;

\echo ''
\echo 'ALL USD BILLING TESTS PASSED'
