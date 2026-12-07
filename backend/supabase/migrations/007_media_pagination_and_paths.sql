-- RECOVERED from the live project's migration ledger (version 20261205130103, name 007_media_pagination_and_paths).
-- Applied to the live database but missing from the repository. Kept verbatim.
-- (The repository's earlier draft "006_media_pagination_security" was never applied and is superseded;
--  see maintenance/superseded/. Gaps in this migration are closed by 008.)

-- ===== 1. Keyset-pagination indexes (created_at desc, id desc is the deterministic order) =====
do $$
declare t text;
begin
  foreach t in array array['notices','events','gallery_items','videos'] loop
    execute format('create index if not exists %I on public.%I (created_at desc, id desc)', t || '_keyset_idx', t);
    execute format('drop index if exists public.%I', t || '_created_idx');   -- superseded by the composite index
  end loop;
end $$;
-- Server-side category filtering for the two paginated lists
create index if not exists gallery_items_cat_keyset_idx on public.gallery_items ((data->>'category'), created_at desc, id desc);
create index if not exists videos_cat_keyset_idx on public.videos ((data->>'category'), created_at desc, id desc);

-- ===== 2. isPublished: visitors only see published rows; staff see everything =====
-- (missing flag = published, so every existing row stays visible)
do $$
declare t text;
begin
  foreach t in array array['notices','events','gallery_items','videos'] loop
    execute format('drop policy if exists "public read" on public.%I', t);
    execute format($p$create policy "public read" on public.%1$I for select to anon, authenticated
                      using (coalesce(data->>'isPublished', 'true') <> 'false')$p$, t);
    execute format('drop policy if exists "staff read all" on public.%I', t);
    execute format($p$create policy "staff read all" on public.%1$I for select to authenticated
                      using ((select private.is_staff()))$p$, t);
  end loop;
end $$;

-- ===== 3. Storage-path shape: stored values must be OUR object paths, never URLs or traversal =====
-- new layout:  gallery|events/<year>/originals|thumbnails/<uuid>.<ext>, notices/<uuid>.<ext>,
--              videos/thumbnails/<uuid>.<ext>, site/<uuid>.<ext>      (legacy flat <folder>/<uuid>.<ext> also valid)
create or replace function private.is_media_path(p text) returns boolean
language sql immutable set search_path = '' as $$
  select p is null or p ~ (
    '^(' ||
      '(gallery|events)/[0-9]{4}/(originals|thumbnails)/' ||
      '|notices/' ||
      '|videos/thumbnails/' ||
      '|(gallery|events|notices|videos|site)/' ||
    ')[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg|png|pdf|doc|docx)$')
$$;
revoke all on function private.is_media_path(text) from public, anon;
grant execute on function private.is_media_path(text) to authenticated;

do $$
declare t text;
begin
  foreach t in array array['notices','events','gallery_items','videos'] loop
    execute format($c$alter table public.%1$I add constraint %1$s_media_paths check (
        private.is_media_path(data->>'storagePath') and private.is_media_path(data->>'thumbnailPath')
        and private.is_media_path(data->>'attachmentPath'))$c$, t);
  end loop;
end $$;
alter table public.site_settings add constraint site_settings_media_paths check (
  private.is_media_path(data->>'campusImagePath') and private.is_media_path(data->>'reunionImagePath'));

-- ===== 4. Video provider whitelist =====
alter table public.videos add constraint videos_provider_check check (
  (data->>'provider') is null or (
    (data->>'provider') = 'youtube' and (data->>'videoId') ~ '^[A-Za-z0-9_-]{11}$'
    or (data->>'provider') = 'vimeo' and (data->>'videoId') ~ '^[0-9]{6,12}$'));

-- ===== 5. Uploads: staff + aal2 + exact path shape (not just a folder prefix) =====
drop policy if exists "staff upload media" on storage.objects;
drop policy if exists "staff update media" on storage.objects;
create policy "staff upload media" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (select private.is_staff()) and private.is_media_path(name));
create policy "staff update media" on storage.objects for update to authenticated
  using (bucket_id = 'media' and (select private.is_staff()))
  with check (bucket_id = 'media' and (select private.is_staff()) and private.is_media_path(name));
