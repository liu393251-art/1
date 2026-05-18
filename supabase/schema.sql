create extension if not exists pgcrypto;

create table if not exists public.farm_players (
  player_id text primary key,
  auth_uid uuid not null unique,
  email text not null,
  coins bigint not null default 0,
  jade bigint not null default 0,
  day integer not null default 1,
  level integer not null default 1,
  progress jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.farm_saves (
  player_id text not null references public.farm_players(player_id) on delete cascade,
  slot smallint not null check (slot >= 0 and slot <= 3),
  payload jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (player_id, slot)
);

create table if not exists public.farm_grants (
  id uuid primary key default gen_random_uuid(),
  player_id text not null references public.farm_players(player_id) on delete cascade,
  player_auth_uid uuid not null,
  coins integer not null default 0 check (coins >= 0),
  jade integer not null default 0 check (jade >= 0),
  reason text,
  created_by_email text not null,
  created_at timestamptz not null default now(),
  applied boolean not null default false,
  applied_at timestamptz
);

alter table public.farm_players enable row level security;
alter table public.farm_saves enable row level security;
alter table public.farm_grants enable row level security;

create or replace function public.farm_is_admin()
returns boolean
language sql
stable
as $$
  select lower(coalesce(auth.jwt() ->> 'email', '')) = '3073891506@qq.com';
$$;

drop policy if exists players_select_owner_or_admin on public.farm_players;
create policy players_select_owner_or_admin
on public.farm_players
for select
using (auth.uid() = auth_uid or public.farm_is_admin());

drop policy if exists players_insert_owner on public.farm_players;
create policy players_insert_owner
on public.farm_players
for insert
with check (auth.uid() = auth_uid);

drop policy if exists players_update_owner on public.farm_players;
create policy players_update_owner
on public.farm_players
for update
using (auth.uid() = auth_uid)
with check (auth.uid() = auth_uid);

drop policy if exists saves_select_owner on public.farm_saves;
create policy saves_select_owner
on public.farm_saves
for select
using (
  exists (
    select 1
    from public.farm_players p
    where p.player_id = farm_saves.player_id
      and p.auth_uid = auth.uid()
  )
);

drop policy if exists saves_insert_owner on public.farm_saves;
create policy saves_insert_owner
on public.farm_saves
for insert
with check (
  exists (
    select 1
    from public.farm_players p
    where p.player_id = farm_saves.player_id
      and p.auth_uid = auth.uid()
  )
);

drop policy if exists saves_update_owner on public.farm_saves;
create policy saves_update_owner
on public.farm_saves
for update
using (
  exists (
    select 1
    from public.farm_players p
    where p.player_id = farm_saves.player_id
      and p.auth_uid = auth.uid()
  )
)
with check (
  exists (
    select 1
    from public.farm_players p
    where p.player_id = farm_saves.player_id
      and p.auth_uid = auth.uid()
  )
);

drop policy if exists grants_select_admin_or_owner on public.farm_grants;
create policy grants_select_admin_or_owner
on public.farm_grants
for select
using (public.farm_is_admin() or auth.uid() = player_auth_uid);

drop policy if exists grants_insert_admin_only on public.farm_grants;
create policy grants_insert_admin_only
on public.farm_grants
for insert
with check (public.farm_is_admin());

create or replace function public.farm_apply_grants(grant_ids uuid[])
returns void
language plpgsql
security definer
as $$
begin
  update public.farm_grants
  set applied = true,
      applied_at = now()
  where id = any(grant_ids)
    and player_auth_uid = auth.uid()
    and applied = false;
end;
$$;

revoke all on function public.farm_apply_grants(uuid[]) from public;
grant execute on function public.farm_apply_grants(uuid[]) to authenticated;
