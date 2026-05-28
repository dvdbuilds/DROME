create table if not exists public.behavioral_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  event_type text not null,
  task_id uuid null,
  rhythm_id uuid null,
  flow_state_id uuid null,
  circle_room_id uuid null,
  task_category text null,
  hour_of_day integer null,
  day_of_week text null,
  momentum_at_event integer null,
  consecutive_skips_at_event integer null,
  work_period_duration_minutes integer null,
  difficulty_level integer null,
  source text null,
  metadata jsonb default '{}'::jsonb,
  synced boolean not null default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

alter table public.behavioral_events
  add column if not exists rhythm_id uuid null,
  add column if not exists flow_state_id uuid null,
  add column if not exists circle_room_id uuid null,
  add column if not exists work_period_duration_minutes integer null,
  add column if not exists source text null,
  add column if not exists metadata jsonb default '{}'::jsonb,
  add column if not exists updated_at timestamptz default now();

alter table public.behavioral_events
  alter column metadata set default '{}'::jsonb,
  alter column synced set default false;

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'behavioral_events'
      and column_name = 'day_of_week'
      and data_type <> 'text'
  ) then
    alter table public.behavioral_events
      alter column day_of_week type text
      using day_of_week::text;
  end if;
end $$;

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'behavioral_events'
      and column_name = 'momentum_at_event'
      and data_type not in ('integer', 'smallint', 'bigint')
  ) then
    alter table public.behavioral_events
      alter column momentum_at_event type integer
      using round(momentum_at_event)::integer;
  end if;

  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'behavioral_events'
      and column_name = 'difficulty_level'
      and data_type <> 'integer'
  ) then
    alter table public.behavioral_events
      alter column difficulty_level type integer
      using case
        when difficulty_level::text ~ '^[0-9]+$' then difficulty_level::text::integer
        else null
      end;
  end if;
end $$;

create index if not exists behavioral_events_user_created_idx
  on public.behavioral_events (user_id, created_at desc);

create index if not exists behavioral_events_event_type_idx
  on public.behavioral_events (event_type);

create index if not exists behavioral_events_task_id_idx
  on public.behavioral_events (task_id);

create index if not exists behavioral_events_rhythm_id_idx
  on public.behavioral_events (rhythm_id);

create index if not exists behavioral_events_flow_state_id_idx
  on public.behavioral_events (flow_state_id);

create index if not exists behavioral_events_circle_room_id_idx
  on public.behavioral_events (circle_room_id);

create index if not exists behavioral_events_synced_idx
  on public.behavioral_events (synced);

alter table public.behavioral_events enable row level security;

drop policy if exists "Users can select own behavioral events" on public.behavioral_events;
create policy "Users can select own behavioral events"
  on public.behavioral_events for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own behavioral events" on public.behavioral_events;
create policy "Users can insert own behavioral events"
  on public.behavioral_events for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own behavioral events" on public.behavioral_events;
create policy "Users can update own behavioral events"
  on public.behavioral_events for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
