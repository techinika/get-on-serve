-- SMTP uses Mail-scoped credentials and the same account ledger as REST.
alter table public.api_keys add column protocol text not null default 'rest'
  check (protocol in ('rest','smtp')),
  add constraint smtp_mail_only check (protocol <> 'smtp' or
    (scopes = array['mail'] and key_prefix ~ '^smtp-[a-f0-9]{24}$'));
create unique index smtp_login on public.api_keys(key_prefix) where protocol = 'smtp';

-- Account/key changes go through the authenticated web handlers. Table-wide
-- grants would override the older column-level revokes.
revoke update, delete on public.accounts, public.api_keys from anon, authenticated;
revoke select on public.api_keys from anon, authenticated;
grant select(id,account_id,name,key_prefix,key_last4,allowed_models,spend_cap_micro_usd,
  spent_micro_usd,rpm_limit,tpm_limit,status,last_used_at,created_at,revoked_at,scopes,protocol)
  on public.api_keys to authenticated;

-- Reserve the exact charge under lock before sending. A pending entry (202)
-- can be reconciled even if the Worker loses its connection after SES accepts.
create function public.mail_reserve(p_account uuid, p_key uuid, p_id text,
  p_endpoint text, p_recipients integer, p_bytes bigint) returns text
language plpgsql security definer set search_path = public as $$
declare a accounts; k api_keys; cost bigint;
begin
  if p_recipients not between 1 and 50 or p_bytes < 0 or p_id is null
    or p_endpoint not in ('emails.send','smtp.send') then raise exception 'Invalid submission'; end if;
  select * into strict a from accounts where id=p_account for update;
  select * into strict k from api_keys where id=p_key and account_id=a.id for update;
  if a.status <> 'active' or not a.mail_enabled or k.status <> 'active'
     or not ('mail'=any(k.scopes)) or (k.protocol='smtp') <> (p_endpoint='smtp.send')
     then return 'denied'; end if;
  perform 1 from mail_rates where key='transactional' and enabled for share;
  perform 1 from pricing_config where id for share;
  select billed_micro_usd into cost from calc_mail_cost('transactional',p_recipients,p_bytes);
  if cost is null or cost <= 0 then raise exception 'Missing mail rate'; end if;
  if cost > a.balance_micro_usd then return 'balance'; end if;
  if k.spent_micro_usd + cost > k.spend_cap_micro_usd then return 'cap'; end if;
  if exists(select 1 from usage_events where request_id=p_id) then raise exception 'Duplicate submission'; end if;
  perform gw_record_usage(a.id,k.id,'transactional',p_endpoint,0,0,0,0,0,null,202,
    'pending',false,false,p_id,'mail',p_recipients,p_bytes,p_recipients);
  return 'reserved';
end $$;

create function public.mail_finish(p_id text, p_status integer, p_error text, p_ms integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare e usage_events; balance bigint;
begin
  select * into e from usage_events where request_id=p_id and product='mail'
    and status_code=202 for update;
  if not found then return false; end if;
  if p_status >= 400 then
    update accounts set balance_micro_usd=balance_micro_usd+e.billed_micro_usd,
      lifetime_spend_micro_usd=lifetime_spend_micro_usd-e.billed_micro_usd
      where id=e.account_id returning balance_micro_usd into balance;
    update api_keys set spent_micro_usd=spent_micro_usd-e.billed_micro_usd where id=e.api_key_id;
    insert into ledger_entries(account_id,kind,amount_micro_usd,balance_after,reference,description)
      values(e.account_id,'refund',e.billed_micro_usd,balance,p_id,'Mail submission failed');
    update usage_events set billed_micro_usd=0, upstream_micro_usd=0,billed_source='error' where id=e.id;
  end if;
  update usage_events set status_code=p_status,error_code=p_error,latency_ms=p_ms where id=e.id;
  return true;
end $$;
revoke all on function public.mail_reserve(uuid,uuid,text,text,integer,bigint),
  public.mail_finish(text,integer,text,integer) from public,anon,authenticated;
grant execute on function public.mail_reserve(uuid,uuid,text,text,integer,bigint),
  public.mail_finish(text,integer,text,integer),
  public.gw_authorize_request(text,text,integer,integer,uuid,text),
  public.gw_record_usage(uuid,uuid,text,text,integer,integer,integer,integer,integer,integer,integer,text,boolean,boolean,text,text,integer,bigint,integer)
  to service_role;
