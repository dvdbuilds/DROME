create table if not exists public.classification_corrections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  source text not null default 'manual_input',
  original_text text null,
  task_title_normalized text null,
  predicted_category text null,
  correct_category text null,
  predicted_preferred_time text null,
  correct_preferred_time text null,
  correction_type text not null default 'category',
  agreement_count integer not null default 1,
  synced boolean not null default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

alter table public.classification_corrections add column if not exists source text not null default 'manual_input';
alter table public.classification_corrections add column if not exists original_text text null;
alter table public.classification_corrections add column if not exists task_title_normalized text null;
alter table public.classification_corrections add column if not exists predicted_category text null;
alter table public.classification_corrections add column if not exists correct_category text null;
alter table public.classification_corrections add column if not exists predicted_preferred_time text null;
alter table public.classification_corrections add column if not exists correct_preferred_time text null;
alter table public.classification_corrections add column if not exists correction_type text not null default 'category';
alter table public.classification_corrections add column if not exists agreement_count integer not null default 1;
alter table public.classification_corrections add column if not exists synced boolean not null default false;
alter table public.classification_corrections add column if not exists updated_at timestamptz default now();

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'classification_corrections'
      and column_name = 'task_title'
  ) then
    alter table public.classification_corrections alter column task_title drop not null;
  end if;

  alter table public.classification_corrections alter column correct_category drop not null;
end $$;

alter table public.classification_corrections
  drop constraint if exists classification_corrections_source_check;
alter table public.classification_corrections
  add constraint classification_corrections_source_check
  check (source in ('brain_dump', 'manual_input', 'rhythm_input', 'task_review', 'dev'));

alter table public.classification_corrections
  drop constraint if exists classification_corrections_type_check;
alter table public.classification_corrections
  add constraint classification_corrections_type_check
  check (correction_type in ('category', 'preferred_time', 'both'));

alter table public.classification_corrections
  drop constraint if exists classification_corrections_original_text_length_check;
alter table public.classification_corrections
  add constraint classification_corrections_original_text_length_check
  check (original_text is null or char_length(original_text) <= 160);

create index if not exists classification_corrections_user_created_idx
  on public.classification_corrections (user_id, created_at desc);

create index if not exists classification_corrections_task_title_normalized_idx
  on public.classification_corrections (task_title_normalized);

create index if not exists classification_corrections_synced_idx
  on public.classification_corrections (synced);

create index if not exists classification_corrections_correct_category_idx
  on public.classification_corrections (correct_category);

alter table public.classification_corrections enable row level security;

drop policy if exists "classification_corrections_select_own" on public.classification_corrections;
create policy "classification_corrections_select_own"
  on public.classification_corrections
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "classification_corrections_insert_own" on public.classification_corrections;
create policy "classification_corrections_insert_own"
  on public.classification_corrections
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "classification_corrections_update_own" on public.classification_corrections;
create policy "classification_corrections_update_own"
  on public.classification_corrections
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
