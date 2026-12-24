-- Omahku: skema Supabase. Tempel SELURUH isi file ini di Dashboard → SQL Editor → Run.
-- Aman dijalankan ulang; data yang sudah ada tidak dihapus.

-- ---------- Tabel ----------
create table if not exists public.households (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 60),
  max_members int  not null default 2,          -- naikkan bila ingin lebih dari 2 anggota
  created_at  timestamptz not null default now()
);

create table if not exists public.members (
  household_id uuid not null references public.households (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  role         text not null check (role in ('owner', 'member')),
  display_name text not null default '',
  email        text not null default '',
  created_at   timestamptz not null default now(),
  primary key (household_id, user_id)
);

create table if not exists public.invites (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  email        text not null,
  name         text not null default '',
  code         text not null unique,
  expires_at   timestamptz not null default now() + interval '7 days',
  created_at   timestamptz not null default now(),
  unique (household_id, email)
);

-- Semua catatan (agenda, tugas, belanja, dst.). "kind" = jenis, "data" = isi.
create table if not exists public.records (
  id           text primary key check (char_length(id) between 1 and 64),
  household_id uuid not null references public.households (id) on delete cascade,
  kind         text not null check (char_length(kind) <= 32),
  data         jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 200000),
  owner_only   boolean not null default false,  -- true: hanya pembuat rumah yang boleh mengubah (key AI keluarga)
  created_at   timestamptz not null default now()
);
create index if not exists records_household_idx on public.records (household_id, id);

-- Penanda ping agar proyek gratis tidak dianggap sepi.
create table if not exists public.heartbeat (
  id   int primary key check (id = 1),
  at   timestamptz not null default now(),
  hits bigint not null default 0
);
insert into public.heartbeat (id) values (1) on conflict do nothing;

-- ---------- Fungsi bantu ----------
create or replace function public.is_member(h uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members m where m.household_id = h and m.user_id = auth.uid());
$$;

create or replace function public.is_owner(h uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members m where m.household_id = h and m.user_id = auth.uid() and m.role = 'owner');
$$;

-- ---------- Keamanan per baris (RLS) ----------
alter table public.households enable row level security;
alter table public.members    enable row level security;
alter table public.invites    enable row level security;
alter table public.records    enable row level security;
alter table public.heartbeat  enable row level security;  -- tanpa policy: hanya lewat ping()

drop policy if exists households_select on public.households;
create policy households_select on public.households for select to authenticated using (public.is_member(id));
drop policy if exists households_update on public.households;
create policy households_update on public.households for update to authenticated using (public.is_owner(id)) with check (public.is_owner(id));

drop policy if exists members_select on public.members;
create policy members_select on public.members for select to authenticated using (public.is_member(household_id));

drop policy if exists invites_select on public.invites;
create policy invites_select on public.invites for select to authenticated using (public.is_owner(household_id));
drop policy if exists invites_delete on public.invites;
create policy invites_delete on public.invites for delete to authenticated using (public.is_owner(household_id));

drop policy if exists records_select on public.records;
create policy records_select on public.records for select to authenticated using (public.is_member(household_id));
drop policy if exists records_insert on public.records;
create policy records_insert on public.records for insert to authenticated
  with check (public.is_member(household_id) and (not owner_only or public.is_owner(household_id)));
drop policy if exists records_update on public.records;
create policy records_update on public.records for update to authenticated
  using (public.is_member(household_id) and (not owner_only or public.is_owner(household_id)))
  with check (public.is_member(household_id) and (not owner_only or public.is_owner(household_id)));
drop policy if exists records_delete on public.records;
create policy records_delete on public.records for delete to authenticated
  using (public.is_member(household_id) and (not owner_only or public.is_owner(household_id)));

-- ---------- Hak akses tabel (pengunjung tanpa login tidak punya akses apa pun) ----------
grant usage on schema public to anon, authenticated;
revoke all on public.households, public.members, public.invites, public.records, public.heartbeat from anon, authenticated;
grant select on public.households, public.members to authenticated;
grant update (name) on public.households to authenticated;
grant select, delete on public.invites to authenticated;
grant select, insert, delete on public.records to authenticated;
grant update (data) on public.records to authenticated;

-- ---------- Aksi ----------
create or replace function public.create_household(p_name text, p_nickname text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
declare h uuid;
begin
  if auth.uid() is null then raise exception 'login_required' using errcode = '42501'; end if;
  insert into public.households (name) values (trim(p_name)) returning id into h;
  insert into public.members (household_id, user_id, role, display_name, email)
  values (h, auth.uid(), 'owner', left(coalesce(trim(p_nickname), ''), 40), coalesce(auth.jwt() ->> 'email', ''));
  return h;
end $$;

create or replace function public.invite_member(p_household uuid, p_email text, p_name text default '') returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_code  text := replace(gen_random_uuid()::text, '-', '');
  v_max   int;
begin
  if not public.is_owner(p_household) then raise exception 'owner_only' using errcode = '42501'; end if;
  if position('@' in v_email) = 0 then raise exception 'email_invalid'; end if;
  select max_members into v_max from public.households where id = p_household for update;
  if exists (select 1 from public.members where household_id = p_household and lower(email) = v_email) then
    raise exception 'already_member';
  end if;
  if (select count(*) from public.members where household_id = p_household)
   + (select count(*) from public.invites where household_id = p_household and email <> v_email) >= v_max then
    raise exception 'household_full';
  end if;
  insert into public.invites (household_id, email, name, code)
  values (p_household, v_email, left(coalesce(trim(p_name), ''), 40), v_code)
  on conflict (household_id, email) do update
    set code = excluded.code, name = excluded.name, expires_at = now() + interval '7 days';
  return v_code;
end $$;

create or replace function public.accept_invite(p_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  inv     public.invites%rowtype;
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_max   int;
begin
  if auth.uid() is null then raise exception 'login_required' using errcode = '42501'; end if;
  select * into inv from public.invites where code = p_code for update;
  if not found or inv.expires_at < now() then raise exception 'invite_invalid'; end if;
  if inv.email <> v_email then raise exception 'invite_email_mismatch'; end if;
  select max_members into v_max from public.households where id = inv.household_id for update;
  if not public.is_member(inv.household_id) then
    if (select count(*) from public.members where household_id = inv.household_id) >= v_max then
      raise exception 'household_full';
    end if;
    insert into public.members (household_id, user_id, role, display_name, email)
    values (inv.household_id, auth.uid(), 'member',
            left(coalesce(nullif(auth.jwt() -> 'user_metadata' ->> 'name', ''), inv.name), 40), v_email);
  end if;
  delete from public.invites where id = inv.id;
  return inv.household_id;
end $$;

create or replace function public.set_my_name(p_name text) returns void
language sql security definer set search_path = '' as $$
  update public.members set display_name = left(trim(p_name), 40) where user_id = auth.uid();
$$;

-- Ubah hanya kolom yang dikirim, dalam satu langkah (RLS tetap berlaku).
create or replace function public.patch_record(p_id text, p_patch jsonb) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  update public.records set data = data || p_patch where id = p_id;
  return found;
end $$;

create or replace function public.ping() returns timestamptz
language sql security definer set search_path = '' as $$
  update public.heartbeat set at = now(), hits = hits + 1 where id = 1 returning at;
$$;

revoke execute on function public.is_member(uuid), public.is_owner(uuid), public.create_household(text, text),
  public.invite_member(uuid, text, text), public.accept_invite(text), public.set_my_name(text),
  public.patch_record(text, jsonb), public.ping() from public, anon;
grant execute on function public.is_member(uuid), public.is_owner(uuid), public.create_household(text, text),
  public.invite_member(uuid, text, text), public.accept_invite(text), public.set_my_name(text),
  public.patch_record(text, jsonb) to authenticated;
grant execute on function public.ping() to anon, authenticated;

-- ---------- Realtime: perubahan pasangan muncul langsung ----------
do $$ begin
  alter publication supabase_realtime add table public.records;
exception when duplicate_object then null;
end $$;
