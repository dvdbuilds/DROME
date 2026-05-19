-- DROME security hardening policies
-- Apply manually in Supabase SQL Editor or through your normal migration flow.
-- This file is intentionally idempotent and avoids destructive data changes.

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------------
-- Optional security support tables
-- ---------------------------------------------------------------------------
create table if not exists public.ai_call_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete cascade,
  request_type text not null,
  created_at timestamptz not null default now()
);

create index if not exists ai_call_log_user_type_created_idx
  on public.ai_call_log (user_id, request_type, created_at desc);

create table if not exists public.security_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete cascade,
  event_type text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists security_log_user_event_created_idx
  on public.security_log (user_id, event_type, created_at desc);

-- ---------------------------------------------------------------------------
-- Enable RLS
-- ---------------------------------------------------------------------------
alter table public.users enable row level security;
alter table public.tasks enable row level security;
alter table public.rhythms enable row level security;
alter table public.sessions enable row level security;
alter table public.behavioral_events enable row level security;
alter table public.behavioral_profiles enable row level security;
alter table public.classification_corrections enable row level security;
alter table public.breakdown_cache enable row level security;
alter table public.ai_call_log enable row level security;
alter table public.security_log enable row level security;

-- ---------------------------------------------------------------------------
-- users: id maps directly to auth.users.id
-- ---------------------------------------------------------------------------
drop policy if exists "users_select_own" on public.users;
create policy "users_select_own"
  on public.users for select
  to authenticated
  using (auth.uid() = id);

drop policy if exists "users_insert_own" on public.users;
create policy "users_insert_own"
  on public.users for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "users_update_own" on public.users;
create policy "users_update_own"
  on public.users for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Subscription fields must be admin-controlled. Do not expose client UI or
-- client-side writes that let users grant themselves premium access.
-- If you apply these revokes, RevenueCat subscription writes should move to
-- a trusted Edge Function/service-role path instead of the mobile client.
revoke update (subscription, subscription_expires_at) on public.users from authenticated;

drop policy if exists "users_delete_own" on public.users;
create policy "users_delete_own"
  on public.users for delete
  to authenticated
  using (auth.uid() = id);

-- ---------------------------------------------------------------------------
-- user-owned tables
-- ---------------------------------------------------------------------------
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

drop policy if exists "sessions_select_own" on public.sessions;
create policy "sessions_select_own" on public.sessions for select to authenticated using (auth.uid() = user_id);
drop policy if exists "sessions_insert_own" on public.sessions;
create policy "sessions_insert_own" on public.sessions for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "sessions_update_own" on public.sessions;
create policy "sessions_update_own" on public.sessions for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "sessions_delete_own" on public.sessions;
create policy "sessions_delete_own" on public.sessions for delete to authenticated using (auth.uid() = user_id);

drop policy if exists "behavioral_events_select_own" on public.behavioral_events;
create policy "behavioral_events_select_own" on public.behavioral_events for select to authenticated using (auth.uid() = user_id);
drop policy if exists "behavioral_events_insert_own" on public.behavioral_events;
create policy "behavioral_events_insert_own" on public.behavioral_events for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "behavioral_events_update_own" on public.behavioral_events;
create policy "behavioral_events_update_own" on public.behavioral_events for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "behavioral_events_delete_own" on public.behavioral_events;
create policy "behavioral_events_delete_own" on public.behavioral_events for delete to authenticated using (auth.uid() = user_id);

drop policy if exists "behavioral_profiles_select_own" on public.behavioral_profiles;
create policy "behavioral_profiles_select_own" on public.behavioral_profiles for select to authenticated using (auth.uid() = user_id);
drop policy if exists "behavioral_profiles_insert_own" on public.behavioral_profiles;
create policy "behavioral_profiles_insert_own" on public.behavioral_profiles for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "behavioral_profiles_update_own" on public.behavioral_profiles;
create policy "behavioral_profiles_update_own" on public.behavioral_profiles for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "behavioral_profiles_delete_own" on public.behavioral_profiles;
create policy "behavioral_profiles_delete_own" on public.behavioral_profiles for delete to authenticated using (auth.uid() = user_id);

drop policy if exists "classification_corrections_select_own" on public.classification_corrections;
create policy "classification_corrections_select_own" on public.classification_corrections for select to authenticated using (auth.uid() = user_id);
drop policy if exists "classification_corrections_insert_own" on public.classification_corrections;
create policy "classification_corrections_insert_own" on public.classification_corrections for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "classification_corrections_update_own" on public.classification_corrections;
create policy "classification_corrections_update_own" on public.classification_corrections for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "classification_corrections_delete_own" on public.classification_corrections;
create policy "classification_corrections_delete_own" on public.classification_corrections for delete to authenticated using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- breakdown_cache
-- Shared read cache. Mobile clients may read cached template/AI steps.
-- Mobile clients must not write cache rows directly; trusted Edge Functions
-- using the service role should insert/update/delete cached breakdowns.
-- ---------------------------------------------------------------------------
drop policy if exists "breakdown_cache_select_authenticated" on public.breakdown_cache;
create policy "breakdown_cache_select_authenticated"
  on public.breakdown_cache for select
  to authenticated
  using (true);

drop policy if exists "breakdown_cache_insert_authenticated" on public.breakdown_cache;
drop policy if exists "breakdown_cache_update_authenticated" on public.breakdown_cache;
drop policy if exists "breakdown_cache_delete_authenticated" on public.breakdown_cache;

-- ---------------------------------------------------------------------------
-- ai_call_log
-- Normal clients can read their own logs. Inserts should normally come from
-- Edge Functions/service role through _shared/rateLimit.ts.
-- ---------------------------------------------------------------------------
drop policy if exists "ai_call_log_select_own" on public.ai_call_log;
create policy "ai_call_log_select_own"
  on public.ai_call_log for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "ai_call_log_insert_own" on public.ai_call_log;
drop policy if exists "ai_call_log_update_own" on public.ai_call_log;
drop policy if exists "ai_call_log_delete_own" on public.ai_call_log;

-- ---------------------------------------------------------------------------
-- security_log
-- Users can read their own security history. Client inserts are intentionally
-- narrow and only allow non-blocking auth telemetry; privileged security events
-- should be written by Edge Functions/service role.
-- ---------------------------------------------------------------------------
drop policy if exists "security_log_select_own" on public.security_log;
create policy "security_log_select_own"
  on public.security_log for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "security_log_insert_limited_own" on public.security_log;
create policy "security_log_insert_limited_own"
  on public.security_log for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and event_type in ('login_observed', 'new_device_login', 'unusual_login_metadata')
  );

drop policy if exists "security_log_update_own" on public.security_log;
drop policy if exists "security_log_delete_own" on public.security_log;
