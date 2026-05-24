do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'circle_rooms'
    ) then
      alter publication supabase_realtime add table public.circle_rooms;
    end if;

    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'circle_participants'
    ) then
      alter publication supabase_realtime add table public.circle_participants;
    end if;
  end if;
end $$;
