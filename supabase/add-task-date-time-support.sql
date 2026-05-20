-- Optional one-off task date/time support for DROME.
-- Apply manually in Supabase SQL Editor or through your migration flow.

alter table public.tasks
  add column if not exists due_date timestamptz,
  add column if not exists due_time time,
  add column if not exists preferred_time text default 'anytime',
  add column if not exists estimated_minutes integer;

-- Convenience generated flags for querying/analytics. Do not insert into these
-- from the mobile app; they are derived from due_date/due_time.
alter table public.tasks
  add column if not exists has_due_date boolean generated always as (due_date is not null) stored,
  add column if not exists has_due_time boolean generated always as (due_time is not null) stored;

create index if not exists tasks_due_date_idx
  on public.tasks (user_id, due_date)
  where due_date is not null;

create index if not exists tasks_preferred_time_idx
  on public.tasks (user_id, preferred_time)
  where preferred_time is not null;
