-- 011: make a FRESH replay of migrations/ converge on the live state.
-- 002_access_control.sql (kept, because it is in the live ledger) creates policies named <table>_public_read
-- (using (true)), <table>_staff_*, media_staff_*, profiles_self_or_admin_read, audit_admin_read,
-- site_settings_*, a duplicate finalize_password_change() and a second bucket `techfest-media`.
-- 007 only drops the policy named "public read", so on a fresh project the surviving
-- `<table>_public_read ... using (true)` policy would show isPublished = false rows to everyone.
-- Production already had these removed by hand (maintenance/004), so there this migration is a NO-OP.
-- Same statements as maintenance/004_remove_duplicate_objects.sql; every one is "if exists" => idempotent.
-- Rollback: none needed (it only removes duplicates whose replacements are created by 002_rls_and_grants / 003 / 007).
begin;

do $$
declare t text;
begin
  foreach t in array array['notices','events','gallery_items','videos'] loop
    execute format('drop policy if exists %I on public.%I', t || '_public_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_staff_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_staff_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_staff_delete', t);
  end loop;
end $$;
drop policy if exists site_settings_public_read on public.site_settings;
drop policy if exists site_settings_staff_update on public.site_settings;
drop policy if exists audit_admin_read on public.audit_log;
drop policy if exists profiles_self_or_admin_read on public.profiles;
drop policy if exists media_staff_select on storage.objects;
drop policy if exists media_staff_insert on storage.objects;
drop policy if exists media_staff_update on storage.objects;
drop policy if exists media_staff_delete on storage.objects;
drop function if exists public.finalize_password_change();
-- The legacy bucket cannot be deleted via SQL; keep it inert, then delete it in Dashboard -> Storage.
update storage.buckets set public = false, file_size_limit = 1 where id = 'techfest-media';

commit;
