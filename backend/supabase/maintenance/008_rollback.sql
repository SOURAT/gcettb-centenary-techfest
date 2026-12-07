-- Rollback of 008. Returns the schema (objects, indexes, policies, grants) to the state 007 left it in. Deletes no rows and no files;
-- rows that already carry the new fields (storagePath, provider, ...) keep them.
begin;

alter table public.gallery_items drop constraint if exists gallery_items_media_fields;
alter table public.videos        drop constraint if exists videos_media_fields;
alter table public.events        drop constraint if exists events_media_fields;
alter table public.notices       drop constraint if exists notices_media_fields;

-- restore 007's (RLS-unusable but original) expression indexes
create index if not exists gallery_items_cat_keyset_idx on public.gallery_items ((data->>'category'), created_at desc, id desc);
create index if not exists videos_cat_keyset_idx        on public.videos ((data->>'category'), created_at desc, id desc);
drop index if exists public.gallery_items_category_keyset_idx;
drop index if exists public.videos_category_keyset_idx;
alter table public.gallery_items drop column if exists category;   -- derived column; no source data is lost
alter table public.videos        drop column if exists category;

-- restore 007's Storage policies exactly
-- Drop both policies before removing is_upload_path, which 008 attached to INSERT and UPDATE.
drop policy if exists "staff upload media" on storage.objects;
drop policy if exists "staff update media" on storage.objects;

create policy "staff upload media" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (select private.is_staff()) and private.is_media_path(name));

create policy "staff update media" on storage.objects for update to authenticated
  using (bucket_id = 'media' and (select private.is_staff()))
  with check (bucket_id = 'media' and (select private.is_staff()) and private.is_media_path(name));

drop function if exists private.is_upload_path(text);

drop function if exists private.is_path_like(text, text);
drop function if exists private.json_int_ok(jsonb, text, numeric, numeric);
drop function if exists private.json_bool_ok(jsonb, text);

-- 008 granted USAGE on schema private to service_role. At 007 that privilege did NOT exist (private ACL was
-- {postgres=UC, authenticated=U}; has_schema_privilege('service_role','private','USAGE') = false; confirmed on the live
-- project 2026-12-06). Revoke only that grant: authenticated's USAGE (001/002) is untouched. The EXECUTE grants 008 made
-- on its own functions disappear with the functions. If someone deliberately granted service_role USAGE after 008 and
-- wants to keep it, remove the next line before running this rollback.
revoke usage on schema private from service_role;

commit;
