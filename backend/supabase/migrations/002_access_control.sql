-- RECOVERED from the live project's migration ledger (version 20261204182051, name 002_access_control).
-- It was applied to the live database but was missing from the repository. Kept verbatim so the repo
-- matches what is deployed. Note: 002_rls_and_grants.sql was applied AFTER this one and re-grants
-- table-level privileges, which is why the live grants are table-level (see docs/architecture.md).
grant usage on schema private to authenticated;
revoke execute on all functions in schema private from public, anon;
grant execute on function private.is_aal2(), private.is_staff(), private.is_admin() to authenticated;
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;

revoke all on public.profiles, public.notices, public.events, public.gallery_items,
              public.videos, public.site_settings, public.audit_log from anon, authenticated;

grant select (id, data, created_at, updated_at) on public.notices, public.events,
      public.gallery_items, public.videos to anon, authenticated;
grant select (id, data, updated_at) on public.site_settings to anon, authenticated;

grant insert (id, data), update (data), delete on public.notices, public.events,
      public.gallery_items, public.videos to authenticated;
grant update (data) on public.site_settings to authenticated;

grant select (id, email, full_name, role, active, must_change_password, created_at)
      on public.profiles to authenticated;
grant select on public.audit_log to authenticated;

alter table public.profiles       enable row level security;
alter table public.notices        enable row level security;
alter table public.events         enable row level security;
alter table public.gallery_items  enable row level security;
alter table public.videos         enable row level security;
alter table public.site_settings  enable row level security;
alter table public.audit_log      enable row level security;

do $$
declare t text;
begin
  foreach t in array array['notices','events','gallery_items','videos'] loop
    execute format('drop policy if exists %I on public.%I', t||'_public_read', t);
    execute format('drop policy if exists %I on public.%I', t||'_staff_insert', t);
    execute format('drop policy if exists %I on public.%I', t||'_staff_update', t);
    execute format('drop policy if exists %I on public.%I', t||'_staff_delete', t);
    execute format('create policy %I on public.%I for select to anon, authenticated using (true)', t||'_public_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check ((select private.is_staff()))', t||'_staff_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using ((select private.is_staff())) with check ((select private.is_staff()))', t||'_staff_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using ((select private.is_staff()))', t||'_staff_delete', t);
  end loop;
end $$;

drop policy if exists site_settings_public_read on public.site_settings;
drop policy if exists site_settings_staff_update on public.site_settings;
create policy site_settings_public_read  on public.site_settings for select to anon, authenticated using (true);
create policy site_settings_staff_update on public.site_settings for update to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

drop policy if exists profiles_self_or_admin_read on public.profiles;
create policy profiles_self_or_admin_read on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select private.is_admin()));

drop policy if exists audit_admin_read on public.audit_log;
create policy audit_admin_read on public.audit_log for select to authenticated
  using ((select private.is_admin()));

create or replace function public.finalize_password_change()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  tmp text;
  cur text;
begin
  if uid is null or not private.is_aal2() then return false; end if;
  select p.temp_password_hash into tmp
    from public.profiles p where p.id = uid and p.active and p.must_change_password;
  if not found then return true; end if;
  select u.encrypted_password into cur from auth.users u where u.id = uid;
  if tmp is not null and cur is distinct from tmp then
    update public.profiles set must_change_password = false where id = uid;
    return true;
  end if;
  return false;
end $$;
revoke execute on function public.finalize_password_change() from public, anon;
grant  execute on function public.finalize_password_change() to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('techfest-media', 'techfest-media', true, 10485760,
        array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists media_staff_insert on storage.objects;
drop policy if exists media_staff_update on storage.objects;
drop policy if exists media_staff_delete on storage.objects;
drop policy if exists media_staff_select on storage.objects;
create policy media_staff_select on storage.objects for select to authenticated
  using (bucket_id = 'techfest-media' and (select private.is_staff()));
create policy media_staff_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'techfest-media' and (select private.is_staff()));
create policy media_staff_update on storage.objects for update to authenticated
  using (bucket_id = 'techfest-media' and (select private.is_staff()))
  with check (bucket_id = 'techfest-media' and (select private.is_staff()));
create policy media_staff_delete on storage.objects for delete to authenticated
  using (bucket_id = 'techfest-media' and (select private.is_staff()));
