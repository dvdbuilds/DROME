-- DROME task/rhythm sync hardening.
-- Apply manually in Supabase SQL Editor or through your migration flow.
-- Non-destructive: only creates missing tables/columns/policies.

create extension if not exists "pgcrypto";

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.rhythms (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now()
);

alter table public.tasks
  add column if not exists category text,
  add column if not exists importance text,
  add column if not exists difficulty text,
  add column if not exists type text,
  add column if not exists source text,
  add column if not exists status text not null default 'active',
  add column if not exists estimated_minutes integer,
  add column if not exists preferred_time text default 'anytime',
  add column if not exists due_date date,
  add column if not exists due_time time,
  add column if not exists skip_count integer not null default 0,
  add column if not exists completed_at timestamptz,
  add column if not exists archived_at timestamptz,
  add column if not exists is_actionable boolean not null default true,
  add column if not exists updated_at timestamptz;

alter table public.rhythms
  add column if not exists frequency text,
  add column if not exists scheduling_style text not null default 'fixed',
  add column if not exists target_frequency_count integer,
  add column if not exists target_frequency_unit text,
  add column if not exists preferred_days jsonb,
  add column if not exists preferred_dates jsonb,
  add column if not exists fixed_days jsonb,
  add column if not exists fixed_dates jsonb,
  add column if not exists period_completion_count integer not null default 0,
  add column if not exists period_started_at timestamptz,
  add column if not exists custom_every integer,
  add column if not exists custom_unit text,
  add column if not exists scheduled_day integer,
  add column if not exists scheduled_date date,
  add column if not exists scheduled_month integer,
  add column if not exists scheduled_month_day integer,
  add column if not exists preferred_time text not null default 'anytime',
  add column if not exists scheduled_time time,
  add column if not exists timed boolean not null default false,
  add column if not exists auto_surface boolean not null default true,
  add column if not exists needs_breakdown boolean not null default false,
  add column if not exists micro_steps jsonb,
  add column if not exists estimated_minutes integer,
  add column if not exists current_streak integer not null default 0,
  add column if not exists longest_streak integer not null default 0,
  add column if not exists completion_rate real,
  add column if not exists last_completed_at timestamptz,
  add column if not exists last_completed_due_key text,
  add column if not exists next_due_at timestamptz,
  add column if not exists streak_icon text,
  add column if not exists source text,
  add column if not exists status text not null default 'active',
  add column if not exists updated_at timestamptz;

create index if not exists tasks_user_status_idx on public.tasks (user_id, status);
create index if not exists rhythms_user_status_idx on public.rhythms (user_id, status);
create index if not exists rhythms_next_due_idx on public.rhythms (user_id, next_due_at);

alter table public.tasks enable row level security;
alter table public.rhythms enable row level security;

drop policy if exists "tasks_select_own" on public.tasks;
create policy "tasks_select_own" on public.tasks for select to authenticated using (auth.uid() = user_id);
drop policy if exists "tasks_insert_own" on public.tasks;
create policy "tasks_insert_own" on public.tasks for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "tasks_update_own" on public.tasks;
create policy "tasks_update_own" on public.tasks for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "tasks_delete_own" on public.tasks;
create policy "tasks_delete_own" on public.tasks for delete to authenticated using (auth.uid() = user_id);

drop policy if exists "rhythms_select_own" on public.rhythms;
create policy "rhythms_select_own" on public.rhythms for select to authenticated using (auth.uid() = user_id);
drop policy if exists "rhythms_insert_own" on public.rhythms;
create policy "rhythms_insert_own" on public.rhythms for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "rhythms_update_own" on public.rhythms;
create policy "rhythms_update_own" on public.rhythms for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "rhythms_delete_own" on public.rhythms;
create policy "rhythms_delete_own" on public.rhythms for delete to authenticated using (auth.uid() = user_id);
