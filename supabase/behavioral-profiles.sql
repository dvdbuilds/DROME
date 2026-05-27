create table if not exists public.behavioral_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  peak_hours integer[] default '{}'::integer[],
  peak_days text[] default '{}'::text[],
  avg_work_period_minutes numeric null,
  category_skip_rates jsonb default '{}'::jsonb,
  avg_skips_before_completion numeric null,
  breakdown_request_rate numeric null,
  preferred_step_count integer null,
  avg_days_between_work_periods numeric null,
  reentry_success_rate numeric null,
  notification_tap_rate numeric null,
  best_notification_hour integer null,
  momentum_avg numeric null,
  completed_task_count integer default 0,
  skipped_task_count integer default 0,
  flow_state_count integer default 0,
  rhythm_completion_count integer default 0,
  last_computed_at timestamptz null,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

alter table public.behavioral_profiles
  add column if not exists peak_hours integer[] default '{}'::integer[],
  add column if not exists peak_days text[] default '{}'::text[],
  add column if not exists avg_work_period_minutes numeric null,
  add column if not exists category_skip_rates jsonb default '{}'::jsonb,
  add column if not exists avg_skips_before_completion numeric null,
  add column if not exists breakdown_request_rate numeric null,
  add column if not exists preferred_step_count integer null,
  add column if not exists avg_days_between_work_periods numeric null,
  add column if not exists reentry_success_rate numeric null,
  add column if not exists notification_tap_rate numeric null,
  add column if not exists best_notification_hour integer null,
  add column if not exists momentum_avg numeric null,
  add column if not exists completed_task_count integer default 0,
  add column if not exists skipped_task_count integer default 0,
  add column if not exists flow_state_count integer default 0,
  add column if not exists rhythm_completion_count integer default 0,
  add column if not exists last_computed_at timestamptz null,
  add column if not exists created_at timestamptz default now(),
  add column if not exists updated_at timestamptz default now();

create index if not exists behavioral_profiles_user_id_idx
  on public.behavioral_profiles (user_id);

create index if not exists behavioral_profiles_last_computed_idx
  on public.behavioral_profiles (last_computed_at);

alter table public.behavioral_profiles enable row level security;

drop policy if exists "Users can select own behavioral profile" on public.behavioral_profiles;
create policy "Users can select own behavioral profile"
  on public.behavioral_profiles for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own behavioral profile" on public.behavioral_profiles;
create policy "Users can insert own behavioral profile"
  on public.behavioral_profiles for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own behavioral profile" on public.behavioral_profiles;
create policy "Users can update own behavioral profile"
  on public.behavioral_profiles for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
