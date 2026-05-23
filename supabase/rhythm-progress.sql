create table if not exists public.rhythm_completions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  rhythm_id uuid not null,
  completed_at timestamptz not null default now(),
  due_key text null,
  source text default 'app',
  created_at timestamptz default now()
);

create unique index if not exists rhythm_completions_user_rhythm_due_key_idx
  on public.rhythm_completions (user_id, rhythm_id, due_key)
  where due_key is not null;

create index if not exists rhythm_completions_user_idx
  on public.rhythm_completions (user_id);

create index if not exists rhythm_completions_rhythm_idx
  on public.rhythm_completions (rhythm_id);

alter table public.rhythm_completions enable row level security;

drop policy if exists "Users can select own rhythm completions" on public.rhythm_completions;
create policy "Users can select own rhythm completions"
  on public.rhythm_completions
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own rhythm completions" on public.rhythm_completions;
create policy "Users can insert own rhythm completions"
  on public.rhythm_completions
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own rhythm completions" on public.rhythm_completions;
create policy "Users can update own rhythm completions"
  on public.rhythm_completions
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own rhythm completions" on public.rhythm_completions;
create policy "Users can delete own rhythm completions"
  on public.rhythm_completions
  for delete
  to authenticated
  using (auth.uid() = user_id);

create table if not exists public.rhythm_progress (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  rhythm_id uuid not null,
  consistency_rate_30d numeric,
  eligible_count_30d integer not null default 0,
  completed_count_30d integer not null default 0,
  tier_badge text,
  next_signal text,
  personal_best_count integer not null default 0,
  current_run_count integer not null default 0,
  last_completed_at timestamptz,
  last_eligible_at timestamptz,
  recovery_window_open boolean not null default false,
  calculated_at timestamptz default now(),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create unique index if not exists rhythm_progress_user_rhythm_idx
  on public.rhythm_progress (user_id, rhythm_id);

create index if not exists rhythm_progress_user_idx
  on public.rhythm_progress (user_id);

create index if not exists rhythm_progress_rhythm_idx
  on public.rhythm_progress (rhythm_id);

create index if not exists rhythm_progress_tier_badge_idx
  on public.rhythm_progress (tier_badge);

create index if not exists rhythm_progress_calculated_at_idx
  on public.rhythm_progress (calculated_at);

alter table public.rhythm_progress enable row level security;

drop policy if exists "Users can select own rhythm progress" on public.rhythm_progress;
create policy "Users can select own rhythm progress"
  on public.rhythm_progress
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own rhythm progress" on public.rhythm_progress;
create policy "Users can insert own rhythm progress"
  on public.rhythm_progress
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own rhythm progress" on public.rhythm_progress;
create policy "Users can update own rhythm progress"
  on public.rhythm_progress
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own rhythm progress" on public.rhythm_progress;
create policy "Users can delete own rhythm progress"
  on public.rhythm_progress
  for delete
  to authenticated
  using (auth.uid() = user_id);
