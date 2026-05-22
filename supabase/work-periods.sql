create table if not exists public.work_periods (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  started_at timestamptz not null,
  last_activity_at timestamptz not null,
  ended_at timestamptz null,
  duration_minutes integer null,
  task_started_count integer not null default 0,
  task_completed_count integer not null default 0,
  task_skipped_count integer not null default 0,
  breakdown_count integer not null default 0,
  brain_dump_count integer not null default 0,
  rhythm_completed_count integer not null default 0,
  momentum_start numeric null,
  momentum_peak numeric null,
  momentum_end numeric null,
  source text default 'auto',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists work_periods_user_started_at_idx
  on public.work_periods (user_id, started_at desc);

create index if not exists work_periods_user_last_activity_at_idx
  on public.work_periods (user_id, last_activity_at desc);

alter table public.work_periods enable row level security;

drop policy if exists "Users can select own work periods" on public.work_periods;
create policy "Users can select own work periods"
  on public.work_periods
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own work periods" on public.work_periods;
create policy "Users can insert own work periods"
  on public.work_periods
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own work periods" on public.work_periods;
create policy "Users can update own work periods"
  on public.work_periods
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own work periods" on public.work_periods;
create policy "Users can delete own work periods"
  on public.work_periods
  for delete
  to authenticated
  using (auth.uid() = user_id);
