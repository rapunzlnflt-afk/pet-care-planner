-- 0014_pawfolio_chores.sql
--
-- Pet Chores (Pawfolio Complete): the owner shares the household's pet jobs
-- (feed, walk, litter...) with family members. Each person gets their own
-- link (chores.html#t=<secret>). Changes none of the earlier tables.
--
-- Design (same pattern as dose sharing, 0004/0005):
--   * The owner's app is the source of truth. It keeps chores, people and
--     check-offs on the phone and mirrors them here through
--     pawfolio_chores_sync() (security invoker, so RLS applies), once the
--     owner has shared at least one link. Nothing goes up before that.
--   * Link holders never get table access. Every call from a family member's
--     phone goes through the pawfolio-chore-share Edge Function, which checks
--     the token and can only: read the household's chores, mark a chore done,
--     undo its own check-off within 5 minutes.
--   * One link per person. Only the sha256 of the secret is stored. Turning a
--     link off sets revoked_at; removing the person deletes the row, so the
--     old link stops working either way.
--   * A household shares only: the owner's first name, people's first names
--     and colours, pet names, chore names/icons/schedules and who did what.
--     No records, vets, notes, medications or other app data.
--   * Double-tap protection is a unique (chore, slot, day): the second tap,
--     from anyone, gets back the first person's check-off instead.

-- =====================================================================
-- 1. Tables
-- =====================================================================
create table if not exists public.pawfolio_chore_households (
  owner_user  uuid primary key references auth.users(id) on delete cascade,
  -- Shown on every link: "Shared by Mom from Pawfolio".
  owner_label text not null default 'Owner' check (char_length(owner_label) between 1 and 40),
  -- Pet names for the link header, e.g. ["Biscuit","Maple"].
  pets        jsonb not null default '[]'::jsonb check (jsonb_typeof(pets) = 'array' and jsonb_array_length(pets) <= 30),
  -- IANA zone of the owner's phone. "Today" for a link holder is today here.
  timezone    text not null default 'UTC',
  updated_at  timestamptz not null default now()
);

create table if not exists public.pawfolio_chore_people (
  id           uuid primary key default gen_random_uuid(),
  owner_user   uuid not null references auth.users(id) on delete cascade,
  -- The owner app's id for this person.
  local_id     text not null check (char_length(local_id) between 1 and 40),
  label        text not null check (char_length(label) between 1 and 40),
  color        text not null default '#5B5BD6' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  -- The owner's own row (no link; check-offs made in Pawfolio).
  is_owner     boolean not null default false,
  token_hash   text unique check (token_hash is null or token_hash ~ '^[0-9a-f]{64}$'),
  revoked_at   timestamptz,
  last_seen_at timestamptz,
  created_at   timestamptz not null default now(),
  unique (owner_user, local_id)
);

create unique index if not exists pawfolio_chore_people_one_owner
  on public.pawfolio_chore_people (owner_user) where is_owner;

create table if not exists public.pawfolio_chores (
  id          uuid primary key default gen_random_uuid(),
  owner_user  uuid not null references auth.users(id) on delete cascade,
  local_id    text not null check (char_length(local_id) between 1 and 40),
  name        text not null check (char_length(name) between 1 and 60),
  icon        text not null default '🐾' check (char_length(icon) between 1 and 8),
  -- Pet name as shown, or null for "All pets".
  pet_label   text check (pet_label is null or char_length(pet_label) <= 60),
  -- daily: one check-off per entry in slots [{label,time:'HH:MM'}]
  -- every: every every_n days counted from start_on
  -- weekly: once a week on weekday (0 = Sunday)
  freq        text not null check (freq in ('daily', 'every', 'weekly')),
  slots       jsonb not null default '[]'::jsonb check (jsonb_typeof(slots) = 'array' and jsonb_array_length(slots) <= 12),
  every_n     integer check (every_n is null or every_n between 2 and 30),
  weekday     integer check (weekday is null or weekday between 0 and 6),
  start_on    date,
  -- Whose job: a person's local_id, or null for Anyone. Anyone can tap Done.
  who         text check (who is null or char_length(who) <= 40),
  sort        integer not null default 0,
  updated_at  timestamptz not null default now(),
  unique (owner_user, local_id),
  check (
    (freq = 'daily'  and jsonb_array_length(slots) >= 1) or
    (freq = 'every'  and every_n is not null and start_on is not null) or
    (freq = 'weekly' and weekday is not null)
  )
);

create table if not exists public.pawfolio_chore_done (
  id          uuid primary key default gen_random_uuid(),
  owner_user  uuid not null references auth.users(id) on delete cascade,
  chore_id    uuid not null references public.pawfolio_chores(id) on delete cascade,
  -- Which time of day for a daily chore (0-based, in time order); 0 otherwise.
  slot        integer not null default 0 check (slot between 0 and 11),
  -- The household's local day the check-off counts for.
  day         date not null,
  person_id   uuid references public.pawfolio_chore_people(id) on delete set null,
  -- Kept so history still reads "Leo" after Leo is removed.
  actor_label text not null check (char_length(actor_label) between 1 and 40),
  done_at     timestamptz not null default now(),
  -- Double-tap protection: one check-off per chore, time and day, from anyone.
  unique (chore_id, slot, day)
);

create index if not exists pawfolio_chore_done_owner_day_idx
  on public.pawfolio_chore_done (owner_user, day);

-- =====================================================================
-- 2. Row level security: the owner sees and changes only their own rows.
--    Link holders have no table access at all (Edge Function only).
-- =====================================================================
alter table public.pawfolio_chore_households enable row level security;
alter table public.pawfolio_chore_people     enable row level security;
alter table public.pawfolio_chores           enable row level security;
alter table public.pawfolio_chore_done       enable row level security;

do $$
declare t text;
begin
  foreach t in array array['pawfolio_chore_households', 'pawfolio_chore_people', 'pawfolio_chores', 'pawfolio_chore_done'] loop
    execute format('drop policy if exists %I on public.%I', t || '_owner_select', t);
    execute format('create policy %I on public.%I for select using (owner_user = auth.uid())', t || '_owner_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_insert', t);
    execute format('create policy %I on public.%I for insert with check (owner_user = auth.uid())', t || '_owner_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_update', t);
    execute format('create policy %I on public.%I for update using (owner_user = auth.uid()) with check (owner_user = auth.uid())', t || '_owner_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_delete', t);
    execute format('create policy %I on public.%I for delete using (owner_user = auth.uid())', t || '_owner_delete', t);
  end loop;
end$$;

-- =====================================================================
-- 3. Owner: mirror the household (security invoker, RLS applies).
--
-- p_people: [{id, name, color, owner, link}] where link is
--   a 64-hex sha256  -> a new link: store the hash, clear revoked_at
--   'off'            -> turn the link off (revoked_at = now)
--   anything else    -> leave the link as it is
-- p_chores: [{id, name, icon, pet, freq, slots, everyN, weekday, start, who}]
-- People and chores missing from the lists are deleted (a deleted chore
-- takes its check-offs with it; a removed person's check-offs keep the name).
-- =====================================================================
create or replace function public.pawfolio_chores_sync(
  p_owner_label text,
  p_timezone    text,
  p_pets        jsonb,
  p_people      jsonb,
  p_chores      jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_tz   text := coalesce(nullif(p_timezone, ''), 'UTC');
  v_x    jsonb;
  v_link text;
  v_i    integer := 0;
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = 'insufficient_privilege';
  end if;
  if jsonb_typeof(p_people) <> 'array' or jsonb_typeof(p_chores) <> 'array' or jsonb_typeof(coalesce(p_pets, '[]')) <> 'array' then
    raise exception 'bad payload' using errcode = 'invalid_parameter_value';
  end if;
  if jsonb_array_length(p_people) > 20 or jsonb_array_length(p_chores) > 100 then
    raise exception 'too many' using errcode = 'program_limit_exceeded';
  end if;
  begin
    perform now() at time zone v_tz;
  exception when others then
    v_tz := 'UTC';
  end;

  insert into public.pawfolio_chore_households (owner_user, owner_label, pets, timezone, updated_at)
  values (v_uid, left(coalesce(nullif(trim(p_owner_label), ''), 'Owner'), 40), coalesce(p_pets, '[]'), v_tz, now())
  on conflict (owner_user) do update
    set owner_label = excluded.owner_label, pets = excluded.pets, timezone = excluded.timezone, updated_at = now();

  -- People
  delete from public.pawfolio_chore_people
  where owner_user = v_uid
    and local_id not in (select x->>'id' from jsonb_array_elements(p_people) x where x->>'id' is not null);

  for v_x in select * from jsonb_array_elements(p_people) loop
    v_link := coalesce(v_x->>'link', '');
    insert into public.pawfolio_chore_people (owner_user, local_id, label, color, is_owner, token_hash, revoked_at)
    values (v_uid, v_x->>'id', left(coalesce(nullif(trim(v_x->>'name'), ''), 'Someone'), 40),
            coalesce(nullif(v_x->>'color', ''), '#5B5BD6'), coalesce((v_x->>'owner')::boolean, false),
            case when v_link ~ '^[0-9a-f]{64}$' then v_link end,
            case when v_link = 'off' then now() end)
    on conflict (owner_user, local_id) do update
      set label      = excluded.label,
          color      = excluded.color,
          is_owner   = excluded.is_owner,
          token_hash = case when v_link ~ '^[0-9a-f]{64}$' then v_link else pawfolio_chore_people.token_hash end,
          revoked_at = case when v_link ~ '^[0-9a-f]{64}$' then null
                            when v_link = 'off' then coalesce(pawfolio_chore_people.revoked_at, now())
                            else pawfolio_chore_people.revoked_at end;
  end loop;

  -- Chores
  delete from public.pawfolio_chores
  where owner_user = v_uid
    and local_id not in (select x->>'id' from jsonb_array_elements(p_chores) x where x->>'id' is not null);

  for v_x in select * from jsonb_array_elements(p_chores) loop
    v_i := v_i + 1;
    insert into public.pawfolio_chores (owner_user, local_id, name, icon, pet_label, freq, slots, every_n, weekday, start_on, who, sort, updated_at)
    values (v_uid, v_x->>'id', left(trim(v_x->>'name'), 60), left(coalesce(nullif(v_x->>'icon', ''), '🐾'), 8),
            nullif(left(v_x->>'pet', 60), ''), v_x->>'freq',
            case when v_x->>'freq' = 'daily' then coalesce(v_x->'slots', '[]') else '[]'::jsonb end,
            case when v_x->>'freq' = 'every' then (v_x->>'everyN')::integer end,
            case when v_x->>'freq' = 'weekly' then (v_x->>'weekday')::integer end,
            case when v_x->>'freq' = 'every' then (v_x->>'start')::date end,
            nullif(nullif(v_x->>'who', ''), 'any'), v_i, now())
    on conflict (owner_user, local_id) do update
      set name = excluded.name, icon = excluded.icon, pet_label = excluded.pet_label, freq = excluded.freq,
          slots = excluded.slots, every_n = excluded.every_n, weekday = excluded.weekday,
          start_on = excluded.start_on, who = excluded.who, sort = excluded.sort, updated_at = now();
  end loop;

  return jsonb_build_object('ok', true);
end$$;

comment on function public.pawfolio_chores_sync(text, text, jsonb, jsonb, jsonb) is
  'Owner: mirror Pet Chores (people, chores, pets) from the Pawfolio app. RLS applies.';

-- Check-offs since a day, plus when each person last opened their link.
create or replace function public.pawfolio_chores_pull(p_since date)
returns jsonb
language sql
security invoker
stable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'done', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id, 'chore', c.local_id, 'slot', d.slot, 'day', d.day,
               'by', p.local_id, 'label', d.actor_label, 'at', d.done_at) order by d.done_at)
      from public.pawfolio_chore_done d
      join public.pawfolio_chores c on c.id = d.chore_id
      left join public.pawfolio_chore_people p on p.id = d.person_id
      where d.owner_user = auth.uid() and d.day >= p_since), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.local_id, 'last_seen_at', p.last_seen_at,
               'link', case when p.token_hash is null then 'none' when p.revoked_at is null then 'on' else 'off' end))
      from public.pawfolio_chore_people p where p.owner_user = auth.uid()), '[]'::jsonb)
  );
$$;

comment on function public.pawfolio_chores_pull(date) is
  'Owner: Pet Chores check-offs since a day and link status per person. RLS applies.';

-- Owner taps Done in Pawfolio (also used to upload a tap made offline).
-- p_day is the owner's local day. Returns the winning check-off, which is
-- someone else's when they got there first ("already").
create or replace function public.pawfolio_chore_done_owner(
  p_chore   text,
  p_slot    integer,
  p_day     date,
  p_done_at timestamptz default null
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_chore uuid;
  v_me    public.pawfolio_chore_people;
  v_row   public.pawfolio_chore_done;
  v_out   text := 'done';
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = 'insufficient_privilege';
  end if;
  select id into v_chore from public.pawfolio_chores where owner_user = v_uid and local_id = p_chore;
  if v_chore is null then
    return jsonb_build_object('outcome', 'no_chore');
  end if;
  select * into v_me from public.pawfolio_chore_people where owner_user = v_uid and is_owner;
  if v_me.id is null then
    return jsonb_build_object('outcome', 'no_owner');
  end if;

  insert into public.pawfolio_chore_done (owner_user, chore_id, slot, day, person_id, actor_label, done_at)
  values (v_uid, v_chore, coalesce(p_slot, 0), p_day, v_me.id, v_me.label, least(coalesce(p_done_at, now()), now()))
  on conflict (chore_id, slot, day) do nothing
  returning * into v_row;

  if v_row.id is null then
    v_out := 'already';
    select * into v_row from public.pawfolio_chore_done where chore_id = v_chore and slot = coalesce(p_slot, 0) and day = p_day;
  end if;

  return jsonb_build_object('outcome', v_out, 'done', jsonb_build_object(
    'id', v_row.id, 'chore', p_chore, 'slot', v_row.slot, 'day', v_row.day,
    'by', (select local_id from public.pawfolio_chore_people where id = v_row.person_id),
    'label', v_row.actor_label, 'at', v_row.done_at));
end$$;

create or replace function public.pawfolio_chore_undo_owner(p_done uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare v_n integer;
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = 'insufficient_privilege';
  end if;
  delete from public.pawfolio_chore_done where id = p_done and owner_user = auth.uid();
  get diagnostics v_n = row_count;
  return jsonb_build_object('outcome', case when v_n > 0 then 'undone' else 'not_found' end);
end$$;

-- =====================================================================
-- 4. Link holders (Edge Function only; not callable by clients).
-- =====================================================================

-- Today in the household's time zone.
create or replace function public.pawfolio_chore_today(p_owner uuid)
returns date
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select (now() at time zone coalesce((select timezone from public.pawfolio_chore_households where owner_user = p_owner), 'UTC'))::date;
$$;

create or replace function public.pawfolio_chore_done_as_member(
  p_person uuid,
  p_chore  uuid,
  p_slot   integer
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_person public.pawfolio_chore_people;
  v_chore  public.pawfolio_chores;
  v_day    date;
  v_slot   integer := coalesce(p_slot, 0);
  v_row    public.pawfolio_chore_done;
  v_out    text := 'done';
begin
  select * into v_person from public.pawfolio_chore_people where id = p_person;
  if v_person.id is null or v_person.revoked_at is not null or v_person.token_hash is null then
    raise exception 'link no longer active' using errcode = 'insufficient_privilege';
  end if;

  select * into v_chore from public.pawfolio_chores where id = p_chore and owner_user = v_person.owner_user;
  if v_chore.id is null then
    raise exception 'not this household''s chore' using errcode = 'insufficient_privilege';
  end if;

  v_day := public.pawfolio_chore_today(v_person.owner_user);

  -- Only today's check-offs, and only times that exist.
  if v_chore.freq = 'daily' then
    if v_slot < 0 or v_slot >= jsonb_array_length(v_chore.slots) then
      return jsonb_build_object('outcome', 'not_due');
    end if;
  elsif v_slot <> 0 then
    return jsonb_build_object('outcome', 'not_due');
  elsif v_chore.freq = 'weekly' and extract(dow from v_day)::integer <> v_chore.weekday then
    return jsonb_build_object('outcome', 'not_due');
  elsif v_chore.freq = 'every' and (v_day < v_chore.start_on or (v_day - v_chore.start_on) % v_chore.every_n <> 0) then
    return jsonb_build_object('outcome', 'not_due');
  end if;

  insert into public.pawfolio_chore_done (owner_user, chore_id, slot, day, person_id, actor_label)
  values (v_person.owner_user, v_chore.id, v_slot, v_day, v_person.id, v_person.label)
  on conflict (chore_id, slot, day) do nothing
  returning * into v_row;

  if v_row.id is null then
    v_out := 'already';
    select * into v_row from public.pawfolio_chore_done where chore_id = v_chore.id and slot = v_slot and day = v_day;
  end if;

  return jsonb_build_object('outcome', v_out, 'done_id', v_row.id, 'label', v_row.actor_label, 'at', v_row.done_at,
                            'mine', v_row.person_id = v_person.id);
end$$;

revoke all on function public.pawfolio_chore_done_as_member(uuid, uuid, integer) from public;
revoke all on function public.pawfolio_chore_done_as_member(uuid, uuid, integer) from anon, authenticated;
comment on function public.pawfolio_chore_done_as_member(uuid, uuid, integer) is
  'Edge Function only: a family member checks off one of today''s chores. Deduped per chore, time and day.';

-- Undo your own check-off, for 5 minutes (same window as dose undo, 0005).
create or replace function public.pawfolio_chore_undo_as_member(p_person uuid, p_done uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_person public.pawfolio_chore_people;
  v_row    public.pawfolio_chore_done;
begin
  select * into v_person from public.pawfolio_chore_people where id = p_person;
  if v_person.id is null or v_person.revoked_at is not null or v_person.token_hash is null then
    raise exception 'link no longer active' using errcode = 'insufficient_privilege';
  end if;

  select * into v_row from public.pawfolio_chore_done where id = p_done for update;
  if v_row.id is null then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_row.person_id is distinct from v_person.id then
    raise exception 'not your check-off' using errcode = 'insufficient_privilege';
  end if;
  if v_row.done_at < now() - interval '5 minutes' then
    return jsonb_build_object('outcome', 'too_late');
  end if;

  delete from public.pawfolio_chore_done where id = v_row.id;
  return jsonb_build_object('outcome', 'undone');
end$$;

revoke all on function public.pawfolio_chore_undo_as_member(uuid, uuid) from public;
revoke all on function public.pawfolio_chore_undo_as_member(uuid, uuid) from anon, authenticated;
revoke all on function public.pawfolio_chore_today(uuid) from public;
revoke all on function public.pawfolio_chore_today(uuid) from anon, authenticated;
comment on function public.pawfolio_chore_undo_as_member(uuid, uuid) is
  'Edge Function only: a family member undoes their own check-off within 5 minutes.';
