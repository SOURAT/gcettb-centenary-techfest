-- RECOVERED from the live project's migration ledger (version 20261205080307, name 006_site_photos).
-- Applied to the live database but missing from the repository. Kept verbatim.
-- Site-wide photos (campus / reunion) are stored in Storage under site/ and referenced from site_settings.data.
drop policy if exists "staff upload media" on storage.objects;
drop policy if exists "staff update media" on storage.objects;

create policy "staff upload media" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (select private.is_staff())
              and (storage.foldername(name))[1] in ('notices','events','gallery','videos','site'));
create policy "staff update media" on storage.objects for update to authenticated
  using (bucket_id = 'media' and (select private.is_staff()))
  with check (bucket_id = 'media' and (select private.is_staff())
              and (storage.foldername(name))[1] in ('notices','events','gallery','videos','site'));

-- Same protection the content tables have: files must go through Storage, never inline in the row.
alter table public.site_settings
  add constraint site_settings_no_inline_blobs check (data::text !~* '\mdata:(image|application)/');
