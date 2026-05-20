-- DROME breakdown cache v2.
-- Apply manually in Supabase SQL editor or via your migration flow.
-- Old rows without prompt_version are intentionally left in place and treated
-- as stale by the app.

create extension if not exists pgcrypto;

create table if not exists public.breakdown_cache (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz default now()
);

alter table public.breakdown_cache
  add column if not exists user_id uuid references auth.users(id) on delete cascade,
  add column if not exists scope text not null default 'generic',
  add column if not exists task_title_normalized text,
  add column if not exists task_family text not null default 'generic_task',
  add column if not exists task_category text,
  add column if not exists category text,
  add column if not exists context_bucket jsonb default '{}'::jsonb,
  add column if not exists prompt_version text,
  add column if not exists variant_type text not null default 'default',
  add column if not exists parent_variant_id uuid,
  add column if not exists steps jsonb,
  add column if not exists micro_steps jsonb,
  add column if not exists source text not null default 'cache',
  add column if not exists generated_by text,
  add column if not exists used_count integer default 0,
  add column if not exists shown_count integer default 0,
  add column if not exists completed_after_shown_count integer default 0,
  add column if not exists not_helpful_count integer default 0,
  add column if not exists needs_smaller_count integer default 0,
  add column if not exists skipped_after_shown_count integer default 0,
  add column if not exists quality_score numeric default 0,
  add column if not exists updated_at timestamptz default now(),
  add column if not exists last_used_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'breakdown_cache_scope_check'
  ) then
    alter table public.breakdown_cache
      add constraint breakdown_cache_scope_check
      check (scope in ('user', 'shared_behavioral', 'generic'))
      not valid;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'breakdown_cache_variant_type_check'
  ) then
    alter table public.breakdown_cache
      add constraint breakdown_cache_variant_type_check
      check (variant_type in ('default', 'smaller', 'alternate'))
      not valid;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'breakdown_cache_source_check'
  ) then
    alter table public.breakdown_cache
      add constraint breakdown_cache_source_check
      check (source in ('ai', 'template', 'cache'))
      not valid;
  end if;
end $$;

create index if not exists breakdown_cache_prompt_version_idx
  on public.breakdown_cache (prompt_version);

create index if not exists breakdown_cache_task_family_idx
  on public.breakdown_cache (task_family);

create index if not exists breakdown_cache_variant_type_idx
  on public.breakdown_cache (variant_type);

create index if not exists breakdown_cache_scope_idx
  on public.breakdown_cache (scope);

create index if not exists breakdown_cache_user_id_idx
  on public.breakdown_cache (user_id);

create index if not exists breakdown_cache_category_idx
  on public.breakdown_cache (category);

create index if not exists breakdown_cache_quality_score_idx
  on public.breakdown_cache (quality_score desc);

create unique index if not exists breakdown_cache_user_variant_unique_idx
  on public.breakdown_cache (
    prompt_version,
    scope,
    user_id,
    task_family,
    variant_type,
    task_title_normalized
  )
  where scope = 'user';

alter table public.breakdown_cache enable row level security;

drop policy if exists "breakdown cache read safe scopes" on public.breakdown_cache;
create policy "breakdown cache read safe scopes"
on public.breakdown_cache
for select
to authenticated
using (
  scope in ('generic', 'shared_behavioral')
  or (scope = 'user' and user_id = auth.uid())
);

-- Clients should not write shared behavioral or generic cache directly.
-- Edge Functions using the service role may insert/update all cache scopes.
drop policy if exists "breakdown cache write own user scope" on public.breakdown_cache;
create policy "breakdown cache write own user scope"
on public.breakdown_cache
for insert
to authenticated
with check (scope = 'user' and user_id = auth.uid());

drop policy if exists "breakdown cache update own user scope" on public.breakdown_cache;
create policy "breakdown cache update own user scope"
on public.breakdown_cache
for update
to authenticated
using (scope = 'user' and user_id = auth.uid())
with check (scope = 'user' and user_id = auth.uid());
