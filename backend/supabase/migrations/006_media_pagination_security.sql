-- 006: pagination indexes, published-only public reads, validated media paths.
-- Idempotent (safe to run twice). Rollback: maintenance/006_rollback.sql.
-- Deploy together with the frontend release that writes the new fields; until then it is
-- fully backward compatible (legacy rows and legacy upload paths keep working).
begin;

-- ---------------------------------------------------------------- 1. Path helpers
-- Single source of truth for "what may exist in the media bucket".
-- Returns the kind of path, or NULL when the path is not allowed.
create or replace function private.media_path_kind(p text) returns text
language sql immutable set search_path = '' as $$
  with c(u) as (values ('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'))
  select case
    when p is null or length(p) > 200 then null
    when p ~ ('^gallery/20[0-9]{2}/originals/'  || u || '\.(jpg|png|webp)$') then 'gallery-original'
    when p ~ ('^gallery/20[0-9]{2}/thumbnails/' || u || '\.(jpg|png|webp)$') then 'gallery-thumb'
    when p ~ ('^events/20[0-9]{2}/originals/'   || u || '\.(jpg|png|webp)$') then 'event-original'
    when p ~ ('^events/20[0-9]{2}/thumbnails/'  || u || '\.(jpg|png|webp)$') then 'event-thumb'
    when p ~ ('^videos/thumbnails/'             || u || '\.(jpg|png|webp)$') then 'video-thumb'
    when p ~ ('^notices/'                       || u || '\.(jpg|png|webp|pdf|doc|docx)$') then 'notice'
    -- LEGACY flat layout written by the pre-006 frontend (uuid or 32-hex name).
    -- Remove this branch in a later migration once the new frontend is live and verified.
    when p ~ ('^(events|gallery|videos)/(' || u || '|[0-9a-f]{32})\.(jpg|png|webp)$') then 'legacy'
    when p ~ ('^notices/[0-9a-f]{32}\.(jpg|png|webp|pdf|doc|docx)$') then 'legacy'
    else null
  end
  from c
$$;

-- true when key is absent, otherwise it must be a whole number within [lo, hi].
create or replace function private.json_int_ok(d jsonb, k text, lo numeric, hi numeric) returns boolean
language sql immutable set search_path = '' as $$
  select case
    when not (d ? k) then true
    when jsonb_typeof(d -> k) <> 'number' then false
    else (d ->> k)::numeric between lo and hi and (d ->> k)::numeric = trunc((d ->> k)::numeric)
  end
$$;

-- true when key is absent, otherwise it must be a JSON boolean.
create or replace function private.json_bool_ok(d jsonb, k text) returns boolean
language sql immutable set search_path = '' as $$
  select not (d ? k) or jsonb_typeof(d -> k) = 'boolean'
$$;

revoke all on function private.media_path_kind(text), private.json_int_ok(jsonb, text, numeric, numeric),
  private.json_bool_ok(jsonb, text) from public, anon;
grant execute on function private.media_path_kind(text), private.json_int_ok(jsonb, text, numeric, numeric),
  private.json_bool_ok(jsonb, text) to authenticated, service_role;
-- CHECK constraints below call these, so any role that writes content needs schema access.
grant usage on schema private to service_role;

-- ---------------------------------------------------------------- 2. Indexes
-- Keyset order is (created_at desc, id desc).
create index if not exists gallery_items_keyset_idx on public.gallery_items (created_at desc, id desc);
create index if not exists videos_keyset_idx        on public.videos (created_at desc, id desc);

-- Category feeds need a REAL column. Measured on 50k rows as `anon`: filtering on the jsonb
-- expression (data ->> 'category') was never indexed -- Postgres will not evaluate a non-leakproof
-- function ahead of the RLS policy -- and scanned all 50,000 rows (914 buffers, 8.8 ms) to return 12.
-- A plain column uses the leakproof text '=' and is index-served (4 buffers, 0.03 ms).
-- It is generated from the JSON, so there is still a single source of truth and clients cannot write it.
alter table public.gallery_items add column if not exists category text generated always as (data ->> 'category') stored;
alter table public.videos        add column if not exists category text generated always as (data ->> 'category') stored;
create index if not exists gallery_items_category_keyset_idx on public.gallery_items (category, created_at desc, id desc);
create index if not exists videos_category_keyset_idx        on public.videos (category, created_at desc, id desc);
-- The first-cut single-column indexes are now redundant (the keyset indexes start with created_at desc).
drop index if exists public.gallery_items_created_idx;
drop index if exists public.videos_created_idx;

-- ---------------------------------------------------------------- 3. Published-only public reads
-- A missing isPublished flag means "published" (all existing rows stay visible).
-- Two policies, because anon cannot execute private.is_staff(): the public one uses no function.
do $$
declare t text;
begin
  foreach t in array array['gallery_items','videos'] loop
    execute format('drop policy if exists "public read" on public.%I', t);
    execute format('drop policy if exists "public read published" on public.%I', t);
    execute format('drop policy if exists "staff read all" on public.%I', t);
    execute format($p$create policy "public read published" on public.%I for select to anon, authenticated
      using ((data ->> 'isPublished') is distinct from 'false')$p$, t);
    execute format($p$create policy "staff read all" on public.%I for select to authenticated
      using ((select private.is_staff()))$p$, t);
  end loop;
end $$;

-- ---------------------------------------------------------------- 4. Row constraints
-- Only constrain the NEW fields, and only when present, so legacy rows remain valid.
-- NB: a CHECK passes on NULL, so every comparison below is NULL-safe (is not distinct from / coalesce).
alter table public.gallery_items drop constraint if exists gallery_items_media_fields;
alter table public.gallery_items add constraint gallery_items_media_fields check (
      (not (data ? 'storagePath')   or private.media_path_kind(data ->> 'storagePath')   is not distinct from 'gallery-original')
  and (not (data ? 'thumbnailPath') or private.media_path_kind(data ->> 'thumbnailPath') is not distinct from 'gallery-thumb')
  and (not (data ? 'mimeType')      or coalesce(data ->> 'mimeType', '') in ('image/jpeg','image/png','image/webp'))
  and private.json_int_ok(data, 'fileSize', 1, 5242880)
  and private.json_int_ok(data, 'width',    1, 20000)
  and private.json_int_ok(data, 'height',   1, 20000)
  and private.json_bool_ok(data, 'isPublished')
);

alter table public.videos drop constraint if exists videos_media_fields;
alter table public.videos add constraint videos_media_fields check (
      (not (data ? 'thumbnailPath') or private.media_path_kind(data ->> 'thumbnailPath') is not distinct from 'video-thumb')
  and private.json_bool_ok(data, 'isPublished')
  -- Only known providers with well-formed IDs: the frontend builds the embed URL from these,
  -- never from user-supplied HTML.
  and (
        (not (data ? 'provider') and not (data ? 'videoId'))
     or (coalesce(data ->> 'provider', '') = 'youtube' and coalesce(data ->> 'videoId', '') ~ '^[A-Za-z0-9_-]{11}$')
     or (coalesce(data ->> 'provider', '') = 'vimeo'   and coalesce(data ->> 'videoId', '') ~ '^[0-9]{6,12}$')
  )
);

-- ---------------------------------------------------------------- 5. Storage policies
-- Upload: staff only AND the object name must be a path this system would generate
-- (blocks traversal, odd extensions, unknown folders). Legacy flat names stay allowed for now.
drop policy if exists "staff upload media" on storage.objects;
create policy "staff upload media" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (select private.is_staff()) and private.media_path_kind(name) is not null);

-- Objects become immutable: no overwrite/rename, so long-lived CDN caching can never serve
-- stale bytes. To change a file, upload a new path and update the row. (Delete is unchanged.)
drop policy if exists "staff update media" on storage.objects;

commit;
