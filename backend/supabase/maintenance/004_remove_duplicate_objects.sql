-- ONE-OFF, specific to the project where a parallel session had created duplicate objects
-- (policies named <table>_public_read / _staff_*, media_staff_*, finalize_password_change(),
-- bucket `techfest-media`). NOT needed on a fresh project. Kept for the audit trail.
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
-- Bucket `techfest-media` cannot be deleted via SQL (Supabase protection). It was made private
-- and size-limited so it is inert; delete it in Dashboard -> Storage.
update storage.buckets set public = false, file_size_limit = 1 where id = 'techfest-media';
