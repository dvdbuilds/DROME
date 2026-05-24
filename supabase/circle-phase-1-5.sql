create or replace function public.complete_expired_circle_room(target_room_id uuid)
returns public.circle_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  target_room public.circle_rooms;
  completed_room public.circle_rooms;
begin
  select *
  into target_room
  from public.circle_rooms
  where id = target_room_id
  limit 1;

  if target_room.id is null then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;

  if auth.uid() is null then
    raise exception 'Sign in required.' using errcode = '28000';
  end if;

  if not (
    target_room.host_user_id = auth.uid()
    or exists (
      select 1
      from public.circle_participants participant
      where participant.room_id = target_room.id
        and participant.user_id = auth.uid()
    )
  ) then
    raise exception 'Room not found.' using errcode = '42501';
  end if;

  if target_room.status <> 'active' then
    return target_room;
  end if;

  if target_room.started_at is null then
    raise exception 'Room has not started.' using errcode = '22023';
  end if;

  if now() < target_room.started_at + make_interval(mins => target_room.duration_minutes) then
    return target_room;
  end if;

  update public.circle_rooms
  set status = 'complete',
      ended_at = coalesce(ended_at, now()),
      updated_at = now()
  where id = target_room_id
  returning * into completed_room;

  return completed_room;
end;
$$;

grant execute on function public.complete_expired_circle_room(uuid) to authenticated;
