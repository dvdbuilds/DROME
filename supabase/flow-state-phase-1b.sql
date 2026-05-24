alter table public.flow_states add column if not exists current_round integer default 1;
alter table public.flow_states add column if not exists current_phase text default 'flow';
alter table public.flow_states add column if not exists actual_flow_minutes integer default 0;
alter table public.flow_states add column if not exists actual_break_minutes integer default 0;
alter table public.flow_states add column if not exists completed_rounds integer default 0;
alter table public.flow_states add column if not exists phase_started_at timestamptz null;
alter table public.flow_states add column if not exists ended_reason text null;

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
