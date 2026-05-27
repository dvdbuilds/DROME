create table if not exists public.model_versions (
  id uuid primary key default gen_random_uuid(),
  version text not null,
  released_at timestamptz default now(),
  accuracy numeric null,
  model_url text null,
  checksum text null,
  created_at timestamptz default now()
);

create index if not exists model_versions_released_at_idx
  on public.model_versions (released_at desc);

alter table public.model_versions enable row level security;

drop policy if exists "model_versions_select_authenticated" on public.model_versions;
create policy "model_versions_select_authenticated"
  on public.model_versions
  for select
  to authenticated
  using (true);
