begin;
do $$
declare a uuid; k uuid; s text;
begin
  select account_id into a from public.api_keys where key_hash='deadbeef';
  update public.accounts set mail_enabled=true,balance_micro_usd=1000 where id=a;
  insert into public.api_keys(account_id,key_hash,key_prefix,key_last4,protocol,scopes,spend_cap_micro_usd)
    values(a,'smtp-test','smtp-'||repeat('a',24),'test','smtp','{mail}',950) returning id into k;
  perform assert_eq('SMTP login cannot submit REST',mail_reserve(a,k,'test-rest','emails.send',1,100),'denied');
  perform assert_eq('SMTP reserve',mail_reserve(a,k,'test-smtp','smtp.send',3,2048),'reserved');
  perform assert_eq('3 recipient charge plus payload', (select balance_micro_usd from accounts where id=a),97::bigint);
  perform assert_eq('cannot overspend',mail_reserve(a,k,'test-extra','smtp.send',1,30),'balance');
  perform assert_eq('refund on rejection',mail_finish('test-smtp',400,'rejected',32),true);
  perform assert_eq('no duplicate refund',mail_finish('test-smtp',400,'rejected',32),false);
  perform assert_eq('balance restored',(select balance_micro_usd from accounts where id=a),1000::bigint);
  update accounts set balance_micro_usd=5000 where id=a;
  perform assert_eq('spend cap',mail_reserve(a,k,'test-cap','smtp.send',4,0),'cap');
  perform assert_eq('new submission',mail_reserve(a,k,'test-ok','smtp.send',1,10),'reserved');
  perform assert_eq('accepted',mail_finish('test-ok',200,null,21),true);
  perform assert_eq('no refund after success',mail_finish('test-ok',500,null,21),false);
  perform assert_eq('key tracks successful send only',(select spent_micro_usd from api_keys where id=k),303::bigint);
end $$;
rollback;
