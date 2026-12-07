insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media', 'media', true, 5242880,
        array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update set public = excluded.public,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Public bucket: files are readable by direct URL only (published content).
-- No anon SELECT policy => anonymous users cannot list or enumerate objects.
create policy "staff list media" on storage.objects for select to authenticated
  using (bucket_id = 'media' and (select private.is_staff()));
create policy "staff upload media" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (select private.is_staff())
              and (storage.foldername(name))[1] in ('notices','events','gallery','videos'));
create policy "staff update media" on storage.objects for update to authenticated
  using (bucket_id = 'media' and (select private.is_staff()))
  with check (bucket_id = 'media' and (select private.is_staff())
              and (storage.foldername(name))[1] in ('notices','events','gallery','videos'));
create policy "staff delete media" on storage.objects for delete to authenticated
  using (bucket_id = 'media' and (select private.is_staff()));
