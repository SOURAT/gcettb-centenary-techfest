-- 008: closes the gaps left by 007 (which is what is deployed). Backward compatible:
--   * existing rows stay valid (field constraints only apply to fields that are present), nothing is deleted.
--   * the currently deployed frontend (which sends none of the new fields) keeps working unchanged.
--   * CHANGES (not purely additive): (a) adds generated column `category` + 2 indexes, drops 007's 2 unusable
--     expression indexes; (b) adds CHECK constraints *_media_fields; (c) REPLACES the Storage INSERT policy
--     "staff upload media" (is_media_path -> stricter private.is_upload_path); (d) GRANTs USAGE on schema
--     `private` to service_role, which did NOT exist at 007 (rollback revokes it).
-- Idempotent. Rollback: maintenance/008_rollback.sql.
begin;

-- ------------------------------------------------------------ 1. helpers (used by CHECK constraints)
-- NULL-safe by construction: a CHECK passes on NULL, so every helper returns a definite true/false.
create or replace function private.is_path_like(p text, prefix text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p ~ ('^' || prefix || '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'), false)
$$;

-- true when key is absent, otherwise it must be a whole JSON number within [lo, hi] (a present JSON null is NOT a number).
create or replace function private.json_int_ok(d jsonb, k text, lo numeric, hi numeric) returns boolean
language sql immutable set search_path = '' as $$
  select case
    when not (d ? k) then true
    when jsonb_typeof(d -> k) is distinct from 'number' then false   -- JSON null, string, bool, array, object (and SQL NULL doc) -> false
    else (d ->> k)::numeric between lo and hi and (d ->> k)::numeric = trunc((d ->> k)::numeric)
  end
$$;

-- true when key is absent, otherwise it must be a JSON boolean.
create or replace function private.json_bool_ok(d jsonb, k text) returns boolean
language sql immutable set search_path = '' as $$
  select not (d ? k) or jsonb_typeof(d -> k) = 'boolean'
$$;

revoke all on function private.is_path_like(text, text), private.json_int_ok(jsonb, text, numeric, numeric),
  private.json_bool_ok(jsonb, text) from public, anon;
grant execute on function private.is_path_like(text, text), private.json_int_ok(jsonb, text, numeric, numeric),
  private.json_bool_ok(jsonb, text) to authenticated, service_role;
grant usage on schema private to service_role;

-- ------------------------------------------------------------ 2. real `category` column
-- Measured on 50k rows as `anon`: filtering on the jsonb expression (data ->> 'category') is never
-- index-served -- Postgres will not evaluate a non-leakproof function ahead of the RLS policy -- and
-- scans every visible row (914 buffers, 8.8 ms to return 12). A plain column uses the leakproof text '='
-- and is index-served (4 buffers, 0.03 ms). Generated from the JSON: one source of truth, not client-writable.
alter table public.gallery_items add column if not exists category text generated always as (data ->> 'category') stored;
alter table public.videos        add column if not exists category text generated always as (data ->> 'category') stored;
-- 002_access_control used column-level grants; be explicit so this works under either regime.
grant select (category) on public.gallery_items, public.videos to anon, authenticated;

create index if not exists gallery_items_category_keyset_idx on public.gallery_items (category, created_at desc, id desc);
create index if not exists videos_category_keyset_idx        on public.videos (category, created_at desc, id desc);
-- 007's expression indexes can never be used under RLS (see above) -> pure write overhead.
drop index if exists public.gallery_items_cat_keyset_idx;
drop index if exists public.videos_cat_keyset_idx;

-- ------------------------------------------------------------ 3. field constraints for the NEW fields
-- Only constrain fields when present, so legacy rows (image URL only) remain valid. 007's *_media_paths
-- constraints stay as the generic "is one of our paths" guard; these add the right KIND per field.
alter table public.gallery_items drop constraint if exists gallery_items_media_fields;
alter table public.gallery_items add constraint gallery_items_media_fields check (
      (not (data ? 'storagePath')   or private.is_path_like(data ->> 'storagePath',   'gallery/20[0-9]{2}/originals/'))
  and (not (data ? 'thumbnailPath') or private.is_path_like(data ->> 'thumbnailPath', 'gallery/20[0-9]{2}/thumbnails/'))
  and (not (data ? 'mimeType')      or coalesce(data ->> 'mimeType', '') in ('image/jpeg','image/png','image/webp'))
  and private.json_int_ok(data, 'fileSize', 1, 5242880)
  and private.json_int_ok(data, 'width',    1, 20000)
  and private.json_int_ok(data, 'height',   1, 20000)
  and private.json_bool_ok(data, 'isPublished')
);

alter table public.videos drop constraint if exists videos_media_fields;
alter table public.videos add constraint videos_media_fields check (
      (not (data ? 'thumbnailPath') or private.is_path_like(data ->> 'thumbnailPath', 'videos/thumbnails/'))
  and private.json_bool_ok(data, 'isPublished')
  -- both or neither: 007's provider check passes when only videoId is present (provider NULL)
  and ((data ? 'provider') = (data ? 'videoId'))
  and (not (data ? 'provider') or coalesce(data ->> 'provider', '') in ('youtube', 'vimeo'))
);

-- events / notices: isPublished must be a real boolean (the read policy compares its text form).
alter table public.events  drop constraint if exists events_media_fields;
alter table public.events  add constraint events_media_fields  check (private.json_bool_ok(data, 'isPublished'));
alter table public.notices drop constraint if exists notices_media_fields;
alter table public.notices add constraint notices_media_fields check (private.json_bool_ok(data, 'isPublished'));

-- ------------------------------------------------------------ 4. stricter upload-path rule
-- 007's is_media_path() shares ONE extension list across all folders and accepts any 4-digit year, so e.g.
-- gallery/1999/originals/<uuid>.pdf was uploadable. is_upload_path() is per-folder (images only outside notices/)
-- and keeps every name the deployed frontend writes: flat <folder>/<uuid>.<ext> and site/<uuid>.<ext>.
create or replace function private.is_upload_path(p text) returns boolean
language sql immutable set search_path = '' as $$
  with c(u) as (values ('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'))
  select coalesce(length(p) <= 200 and (
       p ~ ('^(gallery|events)/20[0-9]{2}/(originals|thumbnails)/' || u || '\.(jpg|png|webp)$')
    or p ~ ('^videos/thumbnails/'                                  || u || '\.(jpg|png|webp)$')
    or p ~ ('^notices/'                                            || u || '\.(jpg|png|webp|pdf|doc|docx)$')
    or p ~ ('^(gallery|events|videos|site)/'                       || u || '\.(jpg|png|webp)$')
  ), false) from c
$$;
revoke all on function private.is_upload_path(text) from public, anon;
grant execute on function private.is_upload_path(text) to authenticated;

drop policy if exists "staff upload media" on storage.objects;
create policy "staff upload media" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (select private.is_staff()) and private.is_upload_path(name));

-- Apply the same strict path validation to Storage object updates/renames.
drop policy if exists "staff update media" on storage.objects;
create policy "staff update media" on storage.objects for update to authenticated
  using (bucket_id = 'media' and (select private.is_staff()))
  with check (bucket_id = 'media' and (select private.is_staff()) and private.is_upload_path(name));

commit;
