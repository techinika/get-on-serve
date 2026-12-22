-- =============================================================================
-- 0008_usd_only.sql
--
-- Settles the system on USD end to end.
--
-- The original design held credits in USD but charged Pesapal in a local
-- currency, converting at a rate pinned in an environment variable
-- (USD_TO_BILLING_RATE). That introduced a whole class of problems for no
-- benefit:
--
--   * The rate drifted against the real market rate, quietly eroding margin.
--   * A top-up quoted at one rate and confirmed at another produced support
--     tickets about "wrong" credit amounts.
--   * Reconciling Pesapal settlements against the ledger required carrying the
--     rate on every row.
--
-- Charging in USD removes all of it: $10 paid becomes $10 of credit, exactly.
--
-- The `currency` and `fx_rate` columns are KEPT rather than dropped. They cost
-- nothing, they document what actually happened on historical rows, and if a
-- local-currency option is ever added the schema already supports it. Only the
-- defaults change.
-- =============================================================================

alter table public.payments
  alter column currency set default 'USD';

alter table public.payments
  alter column fx_rate set default 1;

comment on column public.payments.currency is
  'Currency actually charged by the payment provider. USD for all current traffic.';

comment on column public.payments.fx_rate is
  'USD -> charge currency rate applied at checkout. 1 while charging in USD; '
  'retained so historical non-USD rows stay explainable.';

comment on column public.payments.credit_micro_usd is
  'Credit granted on success, in micro-USD. Frozen at checkout so the customer '
  'receives exactly what they were quoted.';

-- Guards the invariant that a USD payment credits the same amount it charged.
-- A mismatch would mean someone paid $10 and received $7 of credit, which is
-- the kind of bug that is invisible until a customer complains.
alter table public.payments
  add constraint payments_usd_credit_matches_amount
  check (
    currency <> 'USD'
    or credit_micro_usd = round(amount * 1000000)
  );
