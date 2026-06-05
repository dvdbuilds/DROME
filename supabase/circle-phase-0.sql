create extension if not exists "pgcrypto";

create table if not exists public.circle_rooms (
  id uuid primary key default gen_random_uuid(),
  host_user_id uuid references auth.users(id) on delete cascade,
  room_type text not null default 'private',
  visibility text not null default 'private',
  title text not null,
  invite_code text unique,
  duration_minutes integer not null default 45,
  timer_mode text default 'open_ended',
  status text not null default 'waiting',
  started_at timestamptz null,
  ended_at timestamptz null,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

alter table public.circle_rooms add column if not exists host_user_id uuid references auth.users(id) on delete cascade;
alter table public.circle_rooms add column if not exists room_type text not null default 'private';
alter table public.circle_rooms add column if not exists visibility text not null default 'private';
alter table public.circle_rooms add column if not exists title text not null default 'CIRCLE';
alter table public.circle_rooms add column if not exists invite_code text unique;
alter table public.circle_rooms add column if not exists duration_minutes integer not null default 45;
alter table public.circle_rooms add column if not exists timer_mode text default 'open_ended';
alter table public.circle_rooms add column if not exists status text not null default 'waiting';
alter table public.circle_rooms add column if not exists started_at timestamptz null;
alter table public.circle_rooms add column if not exists ended_at timestamptz null;
alter table public.circle_rooms add column if not exists created_at timestamptz default now();
alter table public.circle_rooms add column if not exists updated_at timestamptz default now();

create table if not exists public.circle_participants (
  id uuid primary key default gen_random_uuid(),
  room_id uuid references public.circle_rooms(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  display_name text null,
  commitment_text text null,
  commitment_visibility text default 'private',
  commitment_category text null,
  status text default 'joined',
  joined_at timestamptz default now(),
  left_at timestamptz null,
  completed_checkin text null,
  locked_minutes integer default 0,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

alter table public.circle_participants add column if not exists room_id uuid references public.circle_rooms(id) on delete cascade;
alter table public.circle_participants add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.circle_participants add column if not exists display_name text null;
alter table public.circle_participants add column if not exists commitment_text text null;
alter table public.circle_participants add column if not exists commitment_visibility text default 'private';
alter table public.circle_participants add column if not exists commitment_category text null;
alter table public.circle_participants add column if not exists status text default 'joined';
alter table public.circle_participants add column if not exists joined_at timestamptz default now();
alter table public.circle_participants add column if not exists left_at timestamptz null;
alter table public.circle_participants add column if not exists completed_checkin text null;
alter table public.circle_participants add column if not exists locked_minutes integer default 0;
alter table public.circle_participants add column if not exists created_at timestamptz default now();
alter table public.circle_participants add column if not exists updated_at timestamptz default now();

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'circle_rooms_visibility_check'
  ) then
    alter table public.circle_rooms
      add constraint circle_rooms_visibility_check
      check (visibility in ('private', 'public'));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'circle_rooms_room_type_check'
  ) then
    alter table public.circle_rooms
      add constraint circle_rooms_room_type_check
      check (room_type in ('private', 'study_sprint', 'deep_work', 'night_grind'));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'circle_rooms_status_check'
  ) then
    alter table public.circle_rooms
      add constraint circle_rooms_status_check
      check (status in ('waiting', 'active', 'complete', 'cancelled'));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'circle_participants_commitment_visibility_check'
  ) then
    alter table public.circle_participants
      add constraint circle_participants_commitment_visibility_check
      check (commitment_visibility in ('private', 'category', 'public'));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'circle_participants_status_check'
  ) then
    alter table public.circle_participants
      add constraint circle_participants_status_check
      check (status in ('joined', 'locked_in', 'still_here', 'done', 'resetting', 'left'));
  end if;
end $$;

create index if not exists circle_rooms_invite_code_idx on public.circle_rooms(invite_code);
create index if not exists circle_rooms_host_created_idx on public.circle_rooms(host_user_id, created_at desc);
create index if not exists circle_participants_room_idx on public.circle_participants(room_id);
create index if not exists circle_participants_user_idx on public.circle_participants(user_id);
create unique index if not exists circle_participants_room_user_uidx on public.circle_participants(room_id, user_id);

alter table public.circle_rooms enable row level security;
alter table public.circle_participants enable row level security;

create or replace function public.can_access_circle_room(target_room_id uuid)
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.circle_rooms room
    where room.id = target_room_id
      and (
        room.visibility = 'public'
        or room.host_user_id = auth.uid()
        or exists (
          select 1
          from public.circle_participants participant
          where participant.room_id = room.id
            and participant.user_id = auth.uid()
        )
      )
  );
$$;

create or replace function public.join_circle_room_by_code(target_invite_code text, participant_display_name text default null)
returns public.circle_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  target_room public.circle_rooms;
begin
  select *
  into target_room
  from public.circle_rooms
  where invite_code = regexp_replace(upper(coalesce(target_invite_code, '')), '[^A-Z0-9]', '', 'g')
  limit 1;

  if target_room.id is null then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;

  insert into public.circle_participants (
    room_id,
    user_id,
    display_name,
    status,
    updated_at
  )
  values (
    target_room.id,
    auth.uid(),
    participant_display_name,
    'joined',
    now()
  )
  on conflict (room_id, user_id)
  do update set
    display_name = coalesce(excluded.display_name, public.circle_participants.display_name),
    status = 'joined',
    left_at = null,
    updated_at = now();

  return target_room;
end;
$$;

grant execute on function public.join_circle_room_by_code(text, text) to authenticated;

drop policy if exists "Users can select accessible CIRCLE rooms" on public.circle_rooms;
create policy "Users can select accessible CIRCLE rooms"
on public.circle_rooms
for select
to authenticated
using (public.can_access_circle_room(id));

drop policy if exists "Users can insert hosted CIRCLE rooms" on public.circle_rooms;
create policy "Users can insert hosted CIRCLE rooms"
on public.circle_rooms
for insert
to authenticated
with check (host_user_id = auth.uid());

drop policy if exists "Hosts can update own CIRCLE rooms" on public.circle_rooms;
create policy "Hosts can update own CIRCLE rooms"
on public.circle_rooms
for update
to authenticated
using (host_user_id = auth.uid())
with check (host_user_id = auth.uid());

drop policy if exists "Users can select accessible CIRCLE participants" on public.circle_participants;
create policy "Users can select accessible CIRCLE participants"
on public.circle_participants
for select
to authenticated
using (public.can_access_circle_room(room_id));

drop policy if exists "Users can join CIRCLE rooms as themselves" on public.circle_participants;
create policy "Users can join CIRCLE rooms as themselves"
on public.circle_participants
for insert
to authenticated
with check (user_id = auth.uid() and public.can_access_circle_room(room_id));

drop policy if exists "Users can update own CIRCLE participant row" on public.circle_participants;
create policy "Users can update own CIRCLE participant row"
on public.circle_participants
for update
to authenticated
using (user_id = auth.uid())
with check (user_id = auth.uid());

drop policy if exists "Users can delete own CIRCLE participant row" on public.circle_participants;
create policy "Users can delete own CIRCLE participant row"
on public.circle_participants
for delete
to authenticated
using (user_id = auth.uid());
