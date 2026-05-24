alter table public.flow_states add column if not exists timer_mode text default 'open_ended';
alter table public.flow_states add column if not exists flow_block_minutes integer null;
alter table public.flow_states add column if not exists break_minutes integer null;
alter table public.flow_states add column if not exists rounds integer null;
alter table public.flow_states add column if not exists planned_total_minutes integer null;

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
