-- =============================================================================
-- 0014_identity_management.sql
--
-- RPCs behind sender-identity management, plus automatic re-verification.
--
-- WHY A CRON RE-CHECK: DNS propagation routinely takes hours and occasionally
-- up to 72. Without automatic polling a customer publishes their CNAMEs, sees
-- "pending", and has to keep returning to click Verify. Worse, many will assume
-- it is broken and leave. Hourly re-checking turns verification into something
-- that simply completes.
-- =============================================================================

-- ======================================================= gw_create_identity
-- Insert guarded against cross-tenant domain claims.
--
-- `sender_identities.identity` is globally unique, so a plain insert would fail
-- with a constraint violation that the gateway cannot distinguish from any
-- other database error. This returns a typed reason instead.
create or replace function public.gw_create_identity(
  p_account_id  uuid,
  p_identity    text,
  p_kind        text,
  p_dkim_tokens text[],
  p_status      text default 'pending'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_row   public.sender_identities;
begin
  select account_id into v_owner
    from public.sender_identities
   where identity = p_identity;

  if found then
    if v_owner <> p_account_id then
      -- Someone else owns this domain. Without this check one tenant could
      -- register another's domain and send mail as them.
      return jsonb_build_object('ok', false, 'reason', 'claimed_by_another_account');
    end if;

    -- Re-adding your own identity refreshes the tokens rather than erroring:
    -- SES reissues DKIM tokens if the identity is recreated.
    update public.sender_identities
       set dkim_tokens     = p_dkim_tokens,
           status          = p_status,
           verified_at     = case when p_status = 'verified' then now() else verified_at end,
           last_checked_at = now()
     where identity = p_identity
    returning * into v_row;

    return jsonb_build_object('ok', true, 'row', to_jsonb(v_row));
  end if;

  insert into public.sender_identities
    (account_id, identity, kind, status, dkim_tokens, verified_at, last_checked_at)
  values
    (p_account_id, p_identity, p_kind, p_status, p_dkim_tokens,
     case when p_status = 'verified' then now() else null end, now())
  returning * into v_row;

  return jsonb_build_object('ok', true, 'row', to_jsonb(v_row));
end $$;

revoke all on function public.gw_create_identity(uuid, text, text, text[], text)
  from public, anon, authenticated;

-- ==================================================== gw_set_identity_status
create or replace function public.gw_set_identity_status(
  p_account_id  uuid,
  p_identity    text,
  p_status      text,
  p_dkim_tokens text[] default null
)
returns setof public.sender_identities
language sql
security definer
set search_path = public
as $$
  update public.sender_identities
     set status          = p_status,
         dkim_tokens     = coalesce(p_dkim_tokens, dkim_tokens),
         -- Set once, on the transition to verified. Overwriting it on every
         -- re-check would destroy the record of when sending became possible.
         verified_at     = case
                             when p_status = 'verified' and verified_at is null then now()
                             when p_status <> 'verified' then null
                             else verified_at
                           end,
         last_checked_at = now()
   where account_id = p_account_id
     and identity   = p_identity
  returning *;
$$;

revoke all on function public.gw_set_identity_status(uuid, text, text, text[])
  from public, anon, authenticated;

-- ================================================= pending identity sweep
-- Queues identities still awaiting DNS so the app can re-check them against the
-- provider. The HTTP call cannot happen here — it needs SigV4-signed requests —
-- so pg_cron enqueues and an API route drains, the same pattern as payment
-- reconciliation.
create or replace function public.enqueue_pending_identities()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer := 0;
  r       record;
begin
  for r in
    select si.identity, si.account_id
      from public.sender_identities si
      join public.accounts a on a.id = si.account_id
     where si.status = 'pending'
       and a.status = 'active'
       -- Don't re-check something checked in the last 30 minutes; DNS will not
       -- have changed and each check is an SES API call.
       and (si.last_checked_at is null or si.last_checked_at < now() - interval '30 minutes')
       -- Give up after 7 days. Past that the customer has abandoned it, and
       -- polling forever would accumulate dead work indefinitely.
       and si.created_at > now() - interval '7 days'
     order by si.last_checked_at nulls first
     limit 100
  loop
    perform pgmq.send('identity_verify', jsonb_build_object(
      'identity',   r.identity,
      'account_id', r.account_id
    ));
    v_count := v_count + 1;
  end loop;

  return v_count;
end $$;

revoke all on function public.enqueue_pending_identities()
  from public, anon, authenticated;

select pgmq.create('identity_verify');

-- Extend the queue wrappers to cover the new queue. The whitelist exists so the
-- queue name parameter cannot be used to reach any other queue in the database.
create or replace function public.queue_read(
  p_queue  text,
  p_vt     integer default 60,
  p_qty    integer default 20
)
returns table (msg_id bigint, read_ct integer, enqueued_at timestamptz, message jsonb)
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_queue not in ('payment_reconcile', 'notifications', 'identity_verify') then
    raise exception 'Unknown queue: %', p_queue;
  end if;

  return query
    select r.msg_id, r.read_ct, r.enqueued_at, r.message
      from pgmq.read(p_queue, p_vt, least(p_qty, 100)) r;
end $$;

create or replace function public.queue_archive(p_queue text, p_msg_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_queue not in ('payment_reconcile', 'notifications', 'identity_verify') then
    raise exception 'Unknown queue: %', p_queue;
  end if;
  return pgmq.archive(p_queue, p_msg_id);
end $$;

revoke all on function public.queue_read(text, integer, integer)
  from public, anon, authenticated;
revoke all on function public.queue_archive(text, bigint)
  from public, anon, authenticated;

-- ================================================ queue_send_notification
-- Lets server routes enqueue a customer notification without reaching into
-- pgmq directly. The type is whitelisted so a compromised route cannot flood
-- the queue with arbitrary payloads.
create or replace function public.queue_send_notification(
  p_type       text,
  p_account_id uuid,
  p_payload    jsonb default '{}'
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
begin
  if p_type not in ('identity_verified', 'low_balance', 'margin_alert') then
    raise exception 'Unknown notification type: %', p_type;
  end if;

  select u.email into v_email
    from public.accounts a
    join auth.users u on u.id = a.owner_id
   where a.id = p_account_id;

  if v_email is null then
    return null;   -- nothing to send to
  end if;

  return pgmq.send('notifications', jsonb_build_object(
    'type',       p_type,
    'account_id', p_account_id,
    'email',      v_email
  ) || coalesce(p_payload, '{}'::jsonb));
end $$;

revoke all on function public.queue_send_notification(text, uuid, jsonb)
  from public, anon, authenticated;

-- Hourly, offset from the other jobs so they do not contend.
select cron.schedule(
  'verify-pending-identities',
  '41 * * * *',
  $$
    select public.enqueue_pending_identities();
    select public.trigger_maintenance('/api/cron/verify-identities');
  $$
);

select cron.schedule(
  'purge-identity-archive',
  '50 3 * * *',
  $$ delete from pgmq.a_identity_verify where archived_at < now() - interval '30 days'; $$
);
