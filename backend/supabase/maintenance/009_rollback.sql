-- Rollback of 009: restore the "staff update media" policy exactly as 007 defined it.
begin;
drop policy if exists "staff update media" on storage.objects;
create policy "staff update media" on storage.objects for update to authenticated
  using (bucket_id = 'media' and (select private.is_staff()))
  with check (bucket_id = 'media' and (select private.is_staff()) and private.is_media_path(name));
commit;
