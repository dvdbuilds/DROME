-- Optional exact time and broad timing support for DROME.
-- Apply manually in Supabase SQL Editor or through your migration flow.

alter table public.tasks
  add column if not exists due_time time,
  add column if not exists preferred_time text default 'anytime';

alter table public.rhythms
  add column if not exists scheduled_time time,
  add column if not exists last_completed_due_key text;

-- Existing DROME schemas may already have rhythms.preferred_time as TIME.
-- Convert it to broad text safely so values like morning/afternoon/anytime can be stored.
alter table public.rhythms
  alter column preferred_time type text using (
    case
      when preferred_time is null then 'anytime'
      when preferred_time >= time '05:00' and preferred_time < time '12:00' then 'morning'
      when preferred_time >= time '12:00' and preferred_time < time '17:00' then 'afternoon'
      when preferred_time >= time '17:00' and preferred_time < time '21:00' then 'evening'
      else 'night'
    end
  );

alter table public.rhythms
  alter column preferred_time set default 'anytime';
