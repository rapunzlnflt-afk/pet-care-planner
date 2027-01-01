-- =====================================================================
-- 0016 — Repeat reminders for doses not yet recorded (v3.64.0).
--
-- The first reminder still goes out 30 minutes early (notified_at). While a
-- dose stays pending, the owner is reminded again when it is due, then every
-- 20 minutes until an hour after: due, +20, +40, +60.
--
-- repeat_next_at   null       nothing repeated yet: next at due_at
--                  a time     next repeat, or the end of a "Got it" pause
--                  infinity   no more repeats for this dose
-- repeat_token     lets the "Got it" button on an Android/computer
--                  notification pause this one dose without a sign-in. It can
--                  do nothing else, and only the owner's phones receive it.
--
-- pawfolio_claim_dose_repeats()      worker only
-- pawfolio_snooze_doses(ids)         owner, through RLS (security invoker)
-- pawfolio_snooze_doses_by_token(t)  notification button
--
-- Safe to run twice, and before the new worker or app is live.
-- =====================================================================

alter table public.pawfolio_dose_events
  add column if not exists repeat_next_at timestamptz,
  add column if not exists repeat_token uuid not null default gen_random_uuid();

create unique index if not exists pawfolio_dose_events_repeat_token
  on public.pawfolio_dose_events (repeat_token);

-- Take the repeats that are due and move each to its next time in the same
-- statement, so two overlapping worker runs can never both send one.
create or replace function public.pawfolio_claim_dose_repeats(p_now timestamptz default now())
returns table (event_id uuid, user_id uuid, label text, subject_name text, timezone text, due_at timestamptz, repeat_token uuid)
language sql
security definer
set search_path = public, pg_temp
as $$
  with open as (
    select e.id, s.user_id, s.label, s.subject_name, s.timezone, e.due_at, e.repeat_token,
           -- A dose first announced late (just added, say) waits 20 minutes.
           coalesce(e.repeat_next_at, greatest(e.due_at, e.notified_at + interval '20 minutes')) as next_at
    from public.pawfolio_dose_events e
    join public.pawfolio_dose_schedules s on s.id = e.schedule_id
    where e.status = 'pending'
      and e.notified_at is not null
      and s.enabled
      and e.due_at > p_now - make_interval(mins => s.grace_min)
      and e.due_at < p_now + interval '1 hour'
      and exists (select 1 from public.pawfolio_devices d where d.user_id = s.user_id)
      -- Same double-dose hold as the app: never nag about a dose it says is too soon.
      and not exists (
        select 1 from public.pawfolio_dose_events t
        where t.schedule_id = e.schedule_id and t.status = 'taken'
          and t.taken_at + make_interval(mins => s.interval_min) / 2 > p_now
      )
  ), ready as (
    -- When one is ready, bring along this owner's others within 5 minutes, so
    -- doses given together stay in one notification.
    select o.*, min(o.next_at) over (partition by o.user_id) as first_at
    from open o
    where o.next_at <= p_now + interval '5 minutes'
  ), claimed as (
    update public.pawfolio_dose_events e
    set repeat_next_at = case when n.at <= r.due_at + interval '61 minutes' then n.at else 'infinity'::timestamptz end
    from ready r
    -- Keep the 20-minute rhythm; after an outage, count from now instead.
    cross join lateral (select case when r.first_at > p_now - interval '10 minutes'
                                    then r.first_at else p_now end + interval '20 minutes' as at) n
    where e.id = r.id
      and r.first_at <= p_now
      and e.status = 'pending'
      and (e.repeat_next_at is null or e.repeat_next_at <= p_now + interval '5 minutes')
    returning r.*
  )
  select c.id, c.user_id, c.label, c.subject_name, c.timezone, c.due_at, c.repeat_token
  from claimed c
  order by c.due_at, c.label;
$$;

revoke all on function public.pawfolio_claim_dose_repeats(timestamptz) from public, anon, authenticated;
grant execute on function public.pawfolio_claim_dose_repeats(timestamptz) to service_role;

-- "Got it, remind me later": quiet for 30 minutes. The dose stays pending.
-- Never later than 5 minutes before the dose would be marked missed, so the
-- promised reminder can still arrive. Returns when that will be.
create or replace function public.pawfolio_snooze_doses(p_event_ids uuid[])
returns jsonb
language sql
security invoker
set search_path = public, pg_temp
as $$
  with u as (
    update public.pawfolio_dose_events e
    set repeat_next_at = least(now() + interval '30 minutes', e.due_at + make_interval(mins => s.grace_min - 5))
    from public.pawfolio_dose_schedules s
    where s.id = e.schedule_id
      and e.id = any (p_event_ids[1:50])
      and e.status = 'pending'
      and e.due_at + make_interval(mins => s.grace_min - 10) > now()
      and e.due_at < now() + interval '1 hour'
    returning e.repeat_next_at
  )
  select jsonb_build_object('paused', count(*), 'next_at', min(repeat_next_at)) from u;
$$;

revoke all on function public.pawfolio_snooze_doses(uuid[]) from public, anon;
grant execute on function public.pawfolio_snooze_doses(uuid[]) to authenticated;

create or replace function public.pawfolio_snooze_doses_by_token(p_tokens uuid[])
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  select public.pawfolio_snooze_doses(array(
    select e.id from public.pawfolio_dose_events e where e.repeat_token = any (p_tokens[1:50])
  ));
$$;

revoke all on function public.pawfolio_snooze_doses_by_token(uuid[]) from public;
grant execute on function public.pawfolio_snooze_doses_by_token(uuid[]) to anon, authenticated;
