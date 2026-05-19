-- Optional estimated duration support for DROME.
-- Apply manually in Supabase SQL Editor or through your migration flow.

alter table public.tasks
  add column if not exists estimated_minutes integer;

alter table public.rhythms
  add column if not exists estimated_minutes integer;
