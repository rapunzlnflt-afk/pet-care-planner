-- 0015_pawfolio_chores_skip.sql
--
-- To-Do List (formerly Pet Chores), v3.63.0: Skip with a reason, and a
-- day-by-day Activity that can show "Missed".
--
-- Safe to paste into the SQL editor more than once. Only adds things:
--   * pawfolio_chore_done gets status ('done' | 'skipped', default 'done'),
--     reason and note. Every existing row stays a plain "done".
--   * pawfolio_chores gets track_from: the first day "Missed" may be shown for
--     a chore (the day it was added, or the day its schedule last changed).
--   * New functions for skips. The v3.62.0 functions keep working as before,
--     so the live app and the live Edge Function are fine before and after
--     this runs. pawfolio_chores_pull (used by v3.62.0 apps) leaves skips out,
--     so an app that hasn't updated never shows a skip as "Done".
--
-- Apply order: this file -> Edge Function pawfolio-chore-share -> app.

-- =====================================================================
-- 1. Columns
-- =====================================================================
alter table public.pawfolio_chore_done add column if not exists status text not null default 'done';
alter table public.pawfolio_chore_done add column if not exists reason text;
alter table public.pawfolio_chore_done add column if not exists note   text;
alter table public.pawfolio_chores     add column if not exists track_from date;

-- Reason codes (labels live in the app):
--   weather     Bad weather
--   sick        Pet not feeling well
--   vet         Vet's instructions
--   away        Pet is away (boarding, groomer, vet)
--   supplies    Ran out of food or supplies
--   not_needed  Not needed today
--   other       Other (needs a short note, up to 60 characters)
alter table public.pawfolio_chore_done drop constraint if exists pawfolio_chore_done_status_check;
alter table public.pawfolio_chore_done add constraint pawfolio_chore_done_status_check check (
  (status = 'done' and reason is null and note is null)
  or (status = 'skipped'
      and reason is not null
      and reason in ('weather', 'sick', 'vet', 'away', 'supplies', 'not_needed', 'other')
      and (note is null or char_length(note) between 1 and 60)
      and (reason <> 'other' or note is not null))
);

-- Checks a skip reason + note. Returns the cleaned note, or raises.
create or replace function public.pawfolio_chore_clean_note(p_status text, p_reason text, p_note text)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_status = 'done' then
    return null;
  end if;
  if p_status is distinct from 'skipped' then
    raise exception 'bad status' using errcode = 'invalid_parameter_value';
  end if;
  if p_reason is null or p_reason not in ('weather', 'sick', 'vet', 'away', 'supplies', 'not_needed', 'other') then
    raise exception 'bad reason' using errcode = 'invalid_parameter_value';
  end if;
  if v_note is not null and char_length(v_note) > 60 then
    raise exception 'note too long' using errcode = 'invalid_parameter_value';
  end if;
  if p_reason = 'other' and v_note is null then
    raise exception 'note needed' using errcode = 'invalid_parameter_value';
  end if;
  return v_note;
end$$;

-- =====================================================================
-- 2. Owner sync: same signature as 0014, now also stores trackFrom.
--    A v3.62.0 app sends no trackFrom, so the saved value is kept.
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
  v_from date;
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
    v_from := case when coalesce(v_x->>'trackFrom', '') ~ '^\d{4}-\d{2}-\d{2}$' then (v_x->>'trackFrom')::date end;
    insert into public.pawfolio_chores (owner_user, local_id, name, icon, pet_label, freq, slots, every_n, weekday, start_on, who, sort, track_from, updated_at)
    values (v_uid, v_x->>'id', left(trim(v_x->>'name'), 60), left(coalesce(nullif(v_x->>'icon', ''), '🐾'), 8),
            nullif(left(v_x->>'pet', 60), ''), v_x->>'freq',
            case when v_x->>'freq' = 'daily' then coalesce(v_x->'slots', '[]') else '[]'::jsonb end,
            case when v_x->>'freq' = 'every' then (v_x->>'everyN')::integer end,
            case when v_x->>'freq' = 'weekly' then (v_x->>'weekday')::integer end,
            case when v_x->>'freq' = 'every' then (v_x->>'start')::date end,
            nullif(nullif(v_x->>'who', ''), 'any'), v_i, v_from, now())
    on conflict (owner_user, local_id) do update
      set name = excluded.name, icon = excluded.icon, pet_label = excluded.pet_label, freq = excluded.freq,
          slots = excluded.slots, every_n = excluded.every_n, weekday = excluded.weekday,
          start_on = excluded.start_on, who = excluded.who, sort = excluded.sort,
          track_from = coalesce(excluded.track_from, pawfolio_chores.track_from), updated_at = now();
  end loop;

  return jsonb_build_object('ok', true);
end$$;

comment on function public.pawfolio_chores_sync(text, text, jsonb, jsonb, jsonb) is
  'Owner: mirror the To-Do List (people, chores, pets) from the Pawfolio app. RLS applies.';

-- =====================================================================
-- 3. Owner pull. The v3.62.0 version now leaves skips out; v2 has them.
-- =====================================================================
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
      where d.owner_user = auth.uid() and d.day >= p_since and d.status = 'done'), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.local_id, 'last_seen_at', p.last_seen_at,
               'link', case when p.token_hash is null then 'none' when p.revoked_at is null then 'on' else 'off' end))
      from public.pawfolio_chore_people p where p.owner_user = auth.uid()), '[]'::jsonb)
  );
$$;

create or replace function public.pawfolio_chores_pull_v2(p_since date)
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
               'by', p.local_id, 'label', d.actor_label, 'at', d.done_at,
               'status', d.status, 'reason', d.reason, 'note', d.note) order by d.done_at)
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

comment on function public.pawfolio_chores_pull_v2(date) is
  'Owner: To-Do List check-offs and skips since a day, plus link status per person. RLS applies.';

-- =====================================================================
-- 4. Owner taps Done or Skip in Pawfolio (also uploads taps made offline).
--    Returns the winning check-off; someone else's when they got there
--    first ("already"), whether they did it or skipped it.
-- =====================================================================
create or replace function public.pawfolio_chore_mark_owner(
  p_chore  text,
  p_slot   integer,
  p_day    date,
  p_at     timestamptz default null,
  p_status text default 'done',
  p_reason text default null,
  p_note   text default null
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
  v_st    text := coalesce(p_status, 'done');
  v_note  text;
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = 'insufficient_privilege';
  end if;
  v_note := public.pawfolio_chore_clean_note(v_st, p_reason, p_note);
  select id into v_chore from public.pawfolio_chores where owner_user = v_uid and local_id = p_chore;
  if v_chore is null then
    return jsonb_build_object('outcome', 'no_chore');
  end if;
  select * into v_me from public.pawfolio_chore_people where owner_user = v_uid and is_owner;
  if v_me.id is null then
    return jsonb_build_object('outcome', 'no_owner');
  end if;

  insert into public.pawfolio_chore_done (owner_user, chore_id, slot, day, person_id, actor_label, done_at, status, reason, note)
  values (v_uid, v_chore, coalesce(p_slot, 0), p_day, v_me.id, v_me.label, least(coalesce(p_at, now()), now()),
          v_st, case when v_st = 'skipped' then p_reason end, v_note)
  on conflict (chore_id, slot, day) do nothing
  returning * into v_row;

  if v_row.id is null then
    v_out := 'already';
    select * into v_row from public.pawfolio_chore_done where chore_id = v_chore and slot = coalesce(p_slot, 0) and day = p_day;
  end if;

  return jsonb_build_object('outcome', v_out, 'done', jsonb_build_object(
    'id', v_row.id, 'chore', p_chore, 'slot', v_row.slot, 'day', v_row.day,
    'by', (select local_id from public.pawfolio_chore_people where id = v_row.person_id),
    'label', v_row.actor_label, 'at', v_row.done_at,
    'status', v_row.status, 'reason', v_row.reason, 'note', v_row.note));
end$$;

comment on function public.pawfolio_chore_mark_owner(text, integer, date, timestamptz, text, text, text) is
  'Owner: Done or Skip (with a reason) on a To-Do List chore. Deduped per chore, time and day. RLS applies.';

-- =====================================================================
-- 5. Family links (Edge Function only; not callable by clients).
-- =====================================================================
create or replace function public.pawfolio_chore_mark_as_member(
  p_person uuid,
  p_chore  uuid,
  p_slot   integer,
  p_status text default 'done',
  p_reason text default null,
  p_note   text default null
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
  v_st     text := coalesce(p_status, 'done');
  v_note   text;
begin
  select * into v_person from public.pawfolio_chore_people where id = p_person;
  if v_person.id is null or v_person.revoked_at is not null or v_person.token_hash is null then
    raise exception 'link no longer active' using errcode = 'insufficient_privilege';
  end if;

  select * into v_chore from public.pawfolio_chores where id = p_chore and owner_user = v_person.owner_user;
  if v_chore.id is null then
    raise exception 'not this household''s chore' using errcode = 'insufficient_privilege';
  end if;

  v_note := public.pawfolio_chore_clean_note(v_st, p_reason, p_note);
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

  insert into public.pawfolio_chore_done (owner_user, chore_id, slot, day, person_id, actor_label, status, reason, note)
  values (v_person.owner_user, v_chore.id, v_slot, v_day, v_person.id, v_person.label,
          v_st, case when v_st = 'skipped' then p_reason end, v_note)
  on conflict (chore_id, slot, day) do nothing
  returning * into v_row;

  if v_row.id is null then
    v_out := 'already';
    select * into v_row from public.pawfolio_chore_done where chore_id = v_chore.id and slot = v_slot and day = v_day;
  end if;

  return jsonb_build_object('outcome', v_out, 'done_id', v_row.id, 'label', v_row.actor_label, 'at', v_row.done_at,
                            'mine', v_row.person_id = v_person.id,
                            'status', v_row.status, 'reason', v_row.reason, 'note', v_row.note);
end$$;

revoke all on function public.pawfolio_chore_mark_as_member(uuid, uuid, integer, text, text, text) from public;
revoke all on function public.pawfolio_chore_mark_as_member(uuid, uuid, integer, text, text, text) from anon, authenticated;
comment on function public.pawfolio_chore_mark_as_member(uuid, uuid, integer, text, text, text) is
  'Edge Function only: a family member marks one of today''s chores done or skipped (with a reason). Deduped per chore, time and day.';
