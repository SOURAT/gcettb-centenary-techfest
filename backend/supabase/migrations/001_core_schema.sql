-- GCETTB Techfest: core schema. The `private` schema is NOT exposed through the API.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

-- Never let new public tables/functions be reachable by default.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated, public;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

-- ---------- Helpers (used by RLS policies) ----------
create or replace function private.is_aal2() returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
$$;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null default '',
  role text not null check (role in ('admin','maintainer')),
  active boolean not null default true,
  must_change_password boolean not null default true,
  temp_password_hash text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

create or replace function private.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_aal2() and exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.active and not p.must_change_password
      and p.role in ('admin','maintainer'))
$$;

create or replace function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_aal2() and exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.active and not p.must_change_password
      and p.role = 'admin')
$$;

revoke all on function private.is_aal2(), private.is_staff(), private.is_admin() from public, anon;
grant execute on function private.is_aal2(), private.is_staff(), private.is_admin() to authenticated;

-- Remember the temp-password hash so we can prove the user really changed it.
create or replace function private.capture_temp_hash() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.must_change_password and new.temp_password_hash is null then
    new.temp_password_hash := (select u.encrypted_password from auth.users u where u.id = new.id);
  end if;
  if not new.must_change_password then new.temp_password_hash := null; end if;
  return new;
end $$;
create trigger profiles_temp_hash before insert or update on public.profiles
  for each row execute function private.capture_temp_hash();

-- ---------- Content tables ----------
create or replace function private.touch() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := (select auth.uid());
    new.updated_by := (select auth.uid());
  else
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    new.updated_at := now();
    new.updated_by := (select auth.uid());
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['notices','events','gallery_items','videos'] loop
    execute format($f$
      create table public.%1$I (
        id text primary key check (id ~ '^[A-Za-z0-9_-]{3,64}$'),
        data jsonb not null
          constraint %1$s_is_object check (jsonb_typeof(data) = 'object')
          constraint %1$s_size check (pg_column_size(data) <= 100000)
          constraint %1$s_no_inline_blobs check (data::text !~* '\mdata:(image|application)/'),
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),
        created_by uuid references auth.users(id) on delete set null,
        updated_by uuid references auth.users(id) on delete set null
      )$f$, t);
    execute format('create index %I on public.%I (created_at desc)', t || '_created_idx', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function private.touch()', t || '_touch', t);
  end loop;
end $$;

create table public.site_settings (
  id boolean primary key default true check (id),
  data jsonb not null constraint site_settings_size check (pg_column_size(data) <= 10000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.site_settings enable row level security;

create or replace function private.touch_settings() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := (select auth.uid());
  return new;
end $$;
create trigger site_settings_touch before insert or update on public.site_settings
  for each row execute function private.touch_settings();

insert into public.site_settings (id, data) values (true, jsonb_build_object(
  'name', 'CENTENARY TECHFEST',
  'dateLabel', 'Dates TBA · Centenary Year (1927–2027)',
  'tagline', 'Annual technical festival of Government College of Engineering & Textile Technology, Berhampore — organized as part of the 1927–2027 Centenary Celebrations.'));

-- ---------- Audit trail (append-only, admin-readable) ----------
create table public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  action text not null,
  table_name text not null,
  row_id text,
  detail jsonb
);
alter table public.audit_log enable row level security;

create or replace function private.audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r jsonb := to_jsonb(coalesce(new, old));
begin
  insert into public.audit_log (actor, action, table_name, row_id, detail)
  values ((select auth.uid()), tg_op, tg_table_name,
          coalesce(r ->> 'id', 'settings'),
          jsonb_strip_nulls(jsonb_build_object(
            'title', r -> 'data' ->> 'title', 'email', r ->> 'email',
            'role', r ->> 'role', 'active', r ->> 'active')));
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['notices','events','gallery_items','videos','site_settings','profiles'] loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function private.audit()', t || '_audit', t);
  end loop;
end $$;
