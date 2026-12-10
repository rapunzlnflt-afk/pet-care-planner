-- Supabase's default grants on public tables (RLS is what limits rows).
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
