-- v3.58.0: how much to give ("2 tablets (40 mg)"), copied from the
-- medication's Dosage so a sitter's dose page and dose reminders can show it.
-- Optional; owners write it through the existing row policies.
alter table public.pawfolio_dose_schedules
  add column if not exists dose_amount text;

alter table public.pawfolio_dose_schedules
  drop constraint if exists pawfolio_dose_schedules_dose_amount_len;
alter table public.pawfolio_dose_schedules
  add constraint pawfolio_dose_schedules_dose_amount_len
  check (dose_amount is null or char_length(dose_amount) <= 120);
