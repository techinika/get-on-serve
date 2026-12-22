-- Verifies the PostgREST-facing queue wrappers, which the cron API routes call.
\set ON_ERROR_STOP on
\pset pager off

\echo ''
\echo '-- queue wrappers --'
do $$
declare r record; v_ok boolean; v_count int;
begin
  perform pgmq.send('notifications', jsonb_build_object('type','low_balance','email','a@b.c'));

  select * into r from public.queue_read('notifications', 30, 10);
  perform assert_eq('wrapper reads message', r.message->>'email', 'a@b.c');

  -- A read message must be invisible to a concurrent reader until its
  -- visibility timeout expires, or two cron runs would double-send.
  select count(*) into v_count from public.queue_read('notifications', 30, 10);
  perform assert_eq('read message is invisible', v_count, 0);

  v_ok := public.queue_archive('notifications', r.msg_id);
  perform assert_eq('wrapper archives message', v_ok, true);

  select count(*) into v_count from pgmq.a_notifications where msg_id = r.msg_id;
  perform assert_eq('message lands in archive', v_count, 1);
end $$;

\echo ''
\echo '-- queue name is whitelisted --'
do $$
declare v_raised boolean := false;
begin
  begin
    perform public.queue_read('pg_shadow_or_whatever', 30, 1);
  exception when others then
    v_raised := true;
  end;
  perform assert_eq('unknown queue rejected', v_raised, true);
end $$;

\echo ''
\echo 'ALL QUEUE WRAPPER TESTS PASSED'
