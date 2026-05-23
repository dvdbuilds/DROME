create table if not exists public.global_progress (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  overall_consistency_rate_30d numeric default 0,
  consistent_days_30d integer default 0,
  compounding_score numeric default 100,
  global_personal_best_days integer default 0,
  current_consistent_run_days integer default 0,
  built_rhythm_count integer default 0,
  locked_in_rhythm_count integer default 0,
  calculated_at timestamptz default now(),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create unique index if not exists global_progress_user_idx
  on public.global_progress (user_id);

create index if not exists global_progress_calculated_at_idx
  on public.global_progress (calculated_at);

alter table public.global_progress enable row level security;

drop policy if exists "Users can select own global progress" on public.global_progress;
create policy "Users can select own global progress"
  on public.global_progress
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own global progress" on public.global_progress;
create policy "Users can insert own global progress"
  on public.global_progress
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own global progress" on public.global_progress;
create policy "Users can update own global progress"
  on public.global_progress
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own global progress" on public.global_progress;
create policy "Users can delete own global progress"
  on public.global_progress
  for delete
  to authenticated
  using (auth.uid() = user_id);
