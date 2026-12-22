-- Local-only harness that stands in for the parts of Supabase our migrations
-- depend on, so the schema can be verified against a Postgres container.
-- NOT part of the deployed migration set.
--
-- The supabase/postgres image already provides the anon / authenticated /
-- service_role roles, so this only has to supply the auth schema, which in a
-- real project is created by GoTrue.

create extension if not exists "pgcrypto";

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end $$;

create schema if not exists auth;

create table if not exists auth.users (
  id    uuid primary key default gen_random_uuid(),
  email text unique
);

-- auth.uid() reads the JWT in Supabase; here it returns a session setting so
-- RLS policies can be exercised directly.
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('test.user_id', true), '')::uuid;
$$;

grant usage on schema public, auth to anon, authenticated, service_role;
grant select on auth.users to authenticated, service_role;
