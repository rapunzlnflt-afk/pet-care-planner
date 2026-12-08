-- v3.61.0: how to give a dose ("With food"), shown to sitters with each dose.
alter table public.pawfolio_dose_schedules
  add column if not exists dose_how text
  check (dose_how is null or char_length(dose_how) <= 120);
