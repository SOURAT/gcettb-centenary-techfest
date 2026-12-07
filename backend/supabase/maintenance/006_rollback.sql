-- Rollback of 006. Restores the 001-005 behaviour. Does not delete or alter any content rows
-- or files; rows that already carry the new fields (storagePath, provider, ...) keep them.
-- Note: after rollback, anonymous users can again read rows flagged isPublished=false.
begin;

alter table public.gallery_items drop constraint if exists gallery_items_media_fields;
alter table public.videos        drop constraint if exists videos_media_fields;

do $$
declare t text;
begin
  foreach t in array array['gallery_items','videos'] loop
    execute format('drop policy if exists "public read published" on public.%I', t);
    execute format('drop policy if exists "staff read all" on public.%I', t);
    execute format('drop policy if exists "public read" on public.%I', t);
    execute format('create policy "public read" on public.%I for select to anon, authenticated using (true)', t);
  end loop;
end $$;

create index if not exists gallery_items_created_idx on public.gallery_items (created_at desc);
create index if not exists videos_created_idx        on public.videos (created_at desc);
drop index if exists public.gallery_items_keyset_idx;
drop index if exists public.videos_keyset_idx;
drop index if exists public.gallery_items_category_keyset_idx;
drop index if exists public.videos_category_keyset_idx;
alter table public.gallery_items drop column if exists category;   -- derived column; no source data is lost
alter table public.videos        drop column if exists category;

drop policy if exists "staff upload media" on storage.objects;
create policy "staff upload media" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (select private.is_staff())
              and (storage.foldername(name))[1] in ('notices','events','gallery','videos'));
drop policy if exists "staff update media" on storage.objects;
create policy "staff update media" on storage.objects for update to authenticated
  using (bucket_id = 'media' and (select private.is_staff()))
  with check (bucket_id = 'media' and (select private.is_staff())
              and (storage.foldername(name))[1] in ('notices','events','gallery','videos'));

drop function if exists private.media_path_kind(text);
drop function if exists private.json_int_ok(jsonb, text, numeric, numeric);
drop function if exists private.json_bool_ok(jsonb, text);
-- `grant usage on schema private to service_role` is left in place (harmless).

commit;
