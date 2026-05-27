alter table public.tasks
  add column if not exists is_actionable boolean default true,
  add column if not exists non_actionable_reason text null,
  add column if not exists original_text text null;
