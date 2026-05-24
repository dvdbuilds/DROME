create extension if not exists "pgcrypto";

create table if not exists public.flow_states (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid null,
  focus_label text null,
  started_at timestamptz not null default now(),
  ended_at timestamptz null,
  duration_minutes integer null,
  completed_task boolean not null default false,
  sound_choice text default 'none',
  timer_mode text default 'open_ended',
  flow_block_minutes integer null,
  break_minutes integer null,
  rounds integer null,
  planned_total_minutes integer null,
  current_round integer default 1,
  current_phase text default 'flow',
  actual_flow_minutes integer default 0,
  actual_break_minutes integer default 0,
  completed_rounds integer default 0,
  phase_started_at timestamptz null,
  ended_reason text null,
  source text default 'solo',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

alter table public.flow_states add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.flow_states add column if not exists task_id uuid null;
alter table public.flow_states add column if not exists focus_label text null;
alter table public.flow_states add column if not exists started_at timestamptz not null default now();
alter table public.flow_states add column if not exists ended_at timestamptz null;
alter table public.flow_states add column if not exists duration_minutes integer null;
alter table public.flow_states add column if not exists completed_task boolean not null default false;
alter table public.flow_states add column if not exists sound_choice text default 'none';
alter table public.flow_states add column if not exists timer_mode text default 'open_ended';
alter table public.flow_states add column if not exists flow_block_minutes integer null;
alter table public.flow_states add column if not exists break_minutes integer null;
alter table public.flow_states add column if not exists rounds integer null;
alter table public.flow_states add column if not exists planned_total_minutes integer null;
alter table public.flow_states add column if not exists current_round integer default 1;
alter table public.flow_states add column if not exists current_phase text default 'flow';
alter table public.flow_states add column if not exists actual_flow_minutes integer default 0;
alter table public.flow_states add column if not exists actual_break_minutes integer default 0;
alter table public.flow_states add column if not exists completed_rounds integer default 0;
alter table public.flow_states add column if not exists phase_started_at timestamptz null;
alter table public.flow_states add column if not exists ended_reason text null;
alter table public.flow_states add column if not exists source text default 'solo';
alter table public.flow_states add column if not exists created_at timestamptz default now();
alter table public.flow_states add column if not exists updated_at timestamptz default now();

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'flow_states_timer_mode_check'
      and conrelid = 'public.flow_states'::regclass
  ) then
    alter table public.flow_states
      add constraint flow_states_timer_mode_check
      check (timer_mode in ('open_ended', 'pomodoro', 'deep_flow', 'custom'));
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'flow_states_current_phase_check'
      and conrelid = 'public.flow_states'::regclass
  ) then
    alter table public.flow_states
      add constraint flow_states_current_phase_check
      check (current_phase in ('flow', 'break', 'complete'));
  end if;
end $$;

create index if not exists flow_states_user_started_idx
  on public.flow_states (user_id, started_at desc);

create index if not exists flow_states_task_idx
  on public.flow_states (task_id);

alter table public.flow_states enable row level security;

drop policy if exists "Users can select own flow states" on public.flow_states;
create policy "Users can select own flow states"
  on public.flow_states for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own flow states" on public.flow_states;
create policy "Users can insert own flow states"
  on public.flow_states for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own flow states" on public.flow_states;
create policy "Users can update own flow states"
  on public.flow_states for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own flow states" on public.flow_states;
create policy "Users can delete own flow states"
  on public.flow_states for delete to authenticated
  using (auth.uid() = user_id);

-- TODO: Add circle_id, hosted_by_user_id, participant_count, commitment_text,
-- and reactions when CIRCLE Flow State ships.
