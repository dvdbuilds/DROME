create extension if not exists "pgcrypto";

create table if not exists public.user_entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  revenuecat_app_user_id text not null,
  original_app_user_id text,
  entitlement_id text not null default 'premium',
  is_premium boolean not null default false,
  status text not null default 'unknown',
  product_id text,
  store text,
  environment text,
  purchased_at timestamptz,
  expiration_at timestamptz,
  cancelled_at timestamptz,
  billing_issue_at timestamptz,
  last_event_type text,
  last_event_id text unique,
  raw_event jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

alter table public.user_entitlements add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.user_entitlements add column if not exists revenuecat_app_user_id text not null default '';
alter table public.user_entitlements add column if not exists original_app_user_id text;
alter table public.user_entitlements add column if not exists entitlement_id text not null default 'premium';
alter table public.user_entitlements add column if not exists is_premium boolean not null default false;
alter table public.user_entitlements add column if not exists status text not null default 'unknown';
alter table public.user_entitlements add column if not exists product_id text;
alter table public.user_entitlements add column if not exists store text;
alter table public.user_entitlements add column if not exists environment text;
alter table public.user_entitlements add column if not exists purchased_at timestamptz;
alter table public.user_entitlements add column if not exists expiration_at timestamptz;
alter table public.user_entitlements add column if not exists cancelled_at timestamptz;
alter table public.user_entitlements add column if not exists billing_issue_at timestamptz;
alter table public.user_entitlements add column if not exists last_event_type text;
alter table public.user_entitlements add column if not exists last_event_id text unique;
alter table public.user_entitlements add column if not exists raw_event jsonb not null default '{}'::jsonb;
alter table public.user_entitlements add column if not exists updated_at timestamptz not null default now();
alter table public.user_entitlements add column if not exists created_at timestamptz not null default now();

create unique index if not exists user_entitlements_user_entitlement_uidx
  on public.user_entitlements(user_id, entitlement_id)
  where user_id is not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'user_entitlements_user_id_entitlement_id_key'
      and conrelid = 'public.user_entitlements'::regclass
  ) then
    alter table public.user_entitlements
      add constraint user_entitlements_user_id_entitlement_id_key unique (user_id, entitlement_id);
  end if;
end $$;

create unique index if not exists user_entitlements_last_event_id_uidx
  on public.user_entitlements(last_event_id)
  where last_event_id is not null;

create unique index if not exists user_entitlements_revenuecat_entitlement_uidx
  on public.user_entitlements(revenuecat_app_user_id, entitlement_id);

create index if not exists user_entitlements_user_idx on public.user_entitlements(user_id);
create index if not exists user_entitlements_revenuecat_idx on public.user_entitlements(revenuecat_app_user_id);
create index if not exists user_entitlements_active_idx on public.user_entitlements(user_id, is_premium, expiration_at);

create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'revenuecat',
  event_id text unique,
  event_type text,
  app_user_id text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  status text not null default 'received',
  error text,
  payload jsonb not null default '{}'::jsonb
);

alter table public.webhook_events add column if not exists provider text not null default 'revenuecat';
alter table public.webhook_events add column if not exists event_id text unique;
alter table public.webhook_events add column if not exists event_type text;
alter table public.webhook_events add column if not exists app_user_id text;
alter table public.webhook_events add column if not exists received_at timestamptz not null default now();
alter table public.webhook_events add column if not exists processed_at timestamptz;
alter table public.webhook_events add column if not exists status text not null default 'received';
alter table public.webhook_events add column if not exists error text;
alter table public.webhook_events add column if not exists payload jsonb not null default '{}'::jsonb;

create index if not exists webhook_events_provider_received_idx
  on public.webhook_events(provider, received_at desc);

create index if not exists webhook_events_app_user_idx
  on public.webhook_events(app_user_id, received_at desc);

alter table public.user_entitlements enable row level security;
alter table public.webhook_events enable row level security;

drop policy if exists "Users can select own entitlements" on public.user_entitlements;
create policy "Users can select own entitlements"
  on public.user_entitlements for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "No client entitlement inserts" on public.user_entitlements;
drop policy if exists "No client entitlement updates" on public.user_entitlements;
drop policy if exists "No client entitlement deletes" on public.user_entitlements;

drop policy if exists "No client webhook event access" on public.webhook_events;

comment on table public.user_entitlements is
  'Server-managed RevenueCat entitlement state. Clients may read their own rows; writes must use service role.';

comment on table public.webhook_events is
  'Server-managed webhook audit/idempotency log. Not exposed to mobile clients.';
