-- Just enough of Supabase for the chores migration: auth.users, auth.uid()
-- (from request.jwt.claim.sub, as PostgREST sets it) and the API roles.
create role anon; create role authenticated; create role service_role;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
