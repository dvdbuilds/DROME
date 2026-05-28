create table if not exists public.ai_usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  feature text not null,
  plan text not null default 'free',
  input_chars integer null,
  output_chars integer null,
  risk_flags text[] default '{}'::text[],
  created_at timestamptz default now()
);

alter table public.ai_usage_events
  add column if not exists plan text not null default 'free',
  add column if not exists input_chars integer null,
  add column if not exists output_chars integer null,
  add column if not exists risk_flags text[] default '{}'::text[];

alter table public.ai_usage_events
  alter column plan set default 'free',
  alter column risk_flags set default '{}'::text[];

create index if not exists ai_usage_events_user_created_idx
  on public.ai_usage_events (user_id, created_at desc);

create index if not exists ai_usage_events_feature_idx
  on public.ai_usage_events (feature);

create index if not exists ai_usage_events_plan_idx
  on public.ai_usage_events (plan);

alter table public.ai_usage_events enable row level security;

drop policy if exists "Users can select own AI usage events" on public.ai_usage_events;
create policy "Users can select own AI usage events"
  on public.ai_usage_events for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own AI usage events" on public.ai_usage_events;

drop policy if exists "Users can update own AI usage events" on public.ai_usage_events;

drop policy if exists "Service role can manage AI usage events" on public.ai_usage_events;
create policy "Service role can manage AI usage events"
  on public.ai_usage_events for all to service_role
  using (true)
  with check (true);
