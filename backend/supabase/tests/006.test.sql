-- Tests for migrations/006 and maintenance/006_rollback.sql. Run via tests/run.sh.
-- Roles are switched with SET ROLE and JWT claims, so real RLS / grants / constraints are exercised.
\set ON_ERROR_STOP on
\set m006 :mig '/006_media_pagination_security.sql'
\set r006 :maint '/006_rollback.sql'

create schema t;
create table t.results (n serial, name text, ok boolean, detail text);

create function t.act(r text, sub text, aal text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', sub, 'aal', aal)::text, true);
  execute format('set local role %I', r);
end $$;

-- count rows a query returns, as a given role
create function t.count_as(label text, r text, sub text, aal text, q text, expected int) returns void
language plpgsql as $$
declare got int;
begin
  perform t.act(r, sub, aal);
  begin execute 'select count(*) from (' || q || ') x' into got;
  exception when others then
    reset role; insert into t.results(name, ok, detail) values (label, false, SQLSTATE || ' ' || SQLERRM); return;
  end;
  reset role;
  insert into t.results(name, ok, detail) values (label, got = expected, 'got ' || got || ', expected ' || expected);
end $$;

-- run a statement as a role and expect a specific SQLSTATE ('00000' = success)
create function t.state_as(label text, r text, sub text, aal text, stmt text, expect text) returns void
language plpgsql as $$
declare got text := '00000';
begin
  perform t.act(r, sub, aal);
  begin execute stmt; exception when others then got := SQLSTATE; end;
  reset role;
  insert into t.results(name, ok, detail) values (label, got = expect, 'got ' || got || ', expected ' || expect);
end $$;

-- run a DML statement as a role and expect an affected-row count
create function t.rows_as(label text, r text, sub text, aal text, stmt text, expected int) returns void
language plpgsql as $$
declare n int := -1; got text;
begin
  perform t.act(r, sub, aal);
  begin execute stmt; get diagnostics n = row_count; exception when others then got := SQLSTATE; end;
  reset role;
  insert into t.results(name, ok, detail) values (label, n = expected, coalesce('error ' || got, 'rows ' || n || ', expected ' || expected));
end $$;

create function t.check(label text, cond boolean, detail text default '') returns void language sql as
  $$ insert into t.results(name, ok, detail) values (label, coalesce(cond, false), detail) $$;

\o /dev/null
-- ------------------------------------------------------------------ seed (PRE-006 shapes)
insert into auth.users (id, encrypted_password) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'pw'),   -- active admin
  ('bbbbbbbb-0000-0000-0000-000000000002', 'pw');   -- signed-in user with NO staff profile
insert into public.profiles (id, email, role, active, must_change_password)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'a@x.test', 'admin', true, false);

insert into public.gallery_items (id, data) values
  ('GAL-legacy1', '{"title":"L1","category":"Campus Heritage","image":"https://x.test/storage/v1/object/public/media/gallery/0123456789abcdef0123456789abcdef.jpg"}'),
  ('GAL-legacy2', '{"title":"L2","category":"Techfest","image":"https://x.test/storage/v1/object/public/media/gallery/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jpg"}');
insert into public.videos (id, data) values
  ('VID-legacy1', '{"title":"V1","category":"Highlight Reel","url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ","thumbnail":""}');

-- ------------------------------------------------------------------ apply 006 (twice => idempotent)
\i :m006
\i :m006
select t.check('legacy rows survive migration', (select count(*) from public.gallery_items) = 2 and (select count(*) from public.videos) = 1);

-- ------------------------------------------------------------------ published-only reads
insert into public.gallery_items (id, data) values
  ('GAL-pub-true',  '{"title":"P","category":"Techfest","isPublished":true}'),
  ('GAL-draft',     '{"title":"D","category":"Techfest","isPublished":false}');
insert into public.videos (id, data) values
  ('VID-draft', '{"title":"D","category":"Highlight Reel","isPublished":false}');

select t.count_as('anon sees published + legacy gallery rows only', 'anon', '', '', 'select id from public.gallery_items', 3);
select t.count_as('anon sees published videos only', 'anon', '', '', 'select id from public.videos', 1);
select t.count_as('signed-in non-staff sees published only', 'authenticated', 'bbbbbbbb-0000-0000-0000-000000000002', 'aal2', 'select id from public.gallery_items', 3);
select t.count_as('staff (aal2) sees drafts too', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2', 'select id from public.gallery_items', 4);
select t.count_as('staff at aal1 (no 2FA) does NOT see drafts', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal1', 'select id from public.gallery_items', 3);
select t.count_as('staff sees draft videos', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2', 'select id from public.videos', 2);
select t.state_as('anon has no access to profiles at all (privilege denied)', 'anon', '', '', 'select id from public.profiles', '42501');

-- the store.js saver uses PATCH/DELETE ... return=representation: needs the staff SELECT policy
select t.rows_as('staff UPDATE of a draft row returns the row', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$update public.gallery_items set data = data || '{"title":"D2"}' where id = 'GAL-draft' returning id$$, 1);
select t.state_as('anon cannot update (privilege denied)', 'anon', '', '', $$update public.gallery_items set data = '{}' where id = 'GAL-legacy1'$$, '42501');
select t.rows_as('signed-in non-staff UPDATE affects 0 rows', 'authenticated', 'bbbbbbbb-0000-0000-0000-000000000002', 'aal2', $$update public.gallery_items set data = '{"title":"hax"}' where id = 'GAL-legacy1'$$, 0);
select t.rows_as('signed-in non-staff DELETE affects 0 rows', 'authenticated', 'bbbbbbbb-0000-0000-0000-000000000002', 'aal2', $$delete from public.gallery_items where id = 'GAL-legacy1'$$, 0);

-- ------------------------------------------------------------------ gallery row constraints (as staff)
select t.state_as('gallery: valid new-layout row accepted', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-new1', '{"title":"N","category":"Techfest","storagePath":"gallery/2026/originals/11111111-2222-3333-4444-555555555555.webp","thumbnailPath":"gallery/2026/thumbnails/11111111-2222-3333-4444-555555555555.webp","mimeType":"image/webp","fileSize":123456,"width":1600,"height":900,"isPublished":true}')$$, '00000');
select t.state_as('gallery: traversal in storagePath rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-bad1', '{"storagePath":"gallery/2026/originals/../../../notices/x.webp"}')$$, '23514');
select t.state_as('gallery: legacy flat path NOT accepted in new field', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-bad2', '{"storagePath":"gallery/0123456789abcdef0123456789abcdef.jpg"}')$$, '23514');
select t.state_as('gallery: thumbnail path in the originals slot rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-bad3', '{"storagePath":"gallery/2026/thumbnails/11111111-2222-3333-4444-555555555555.webp"}')$$, '23514');
select t.state_as('gallery: other-folder path rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-bad4', '{"storagePath":"events/2026/originals/11111111-2222-3333-4444-555555555555.webp"}')$$, '23514');
select t.state_as('gallery: fileSize over 5 MB rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-bad5', '{"fileSize":6000000}')$$, '23514');
select t.state_as('gallery: fileSize as text rejected (no cast crash)', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-bad6', '{"fileSize":"abc"}')$$, '23514');
select t.state_as('gallery: fractional width rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-bad7', '{"width":10.5}')$$, '23514');
select t.state_as('gallery: unsupported mimeType rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-bad8', '{"mimeType":"image/svg+xml"}')$$, '23514');
select t.state_as('gallery: JSON-null mimeType rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-bad10', '{"mimeType":null}')$$, '23514');
select t.state_as('gallery: garbage (non-path) storagePath rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-bad11', '{"storagePath":"https://evil.test/x.jpg"}')$$, '23514');
select t.state_as('video: JSON-null provider rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.videos(id,data) values ('VID-b8', '{"provider":null,"videoId":null}')$$, '23514');
select t.state_as('gallery: isPublished must be boolean', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-bad9', '{"isPublished":"false"}')$$, '23514');
select t.state_as('gallery: legacy-shaped row (image URL only) still accepted', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-legacy3', '{"title":"L3","category":"Techfest","image":"https://x.test/a.jpg"}')$$, '00000');
select t.state_as('gallery: inline base64 still blocked (001 constraint intact)', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data) values ('GAL-b64', '{"image":"data:image/jpeg;base64,AAAA"}')$$, '23514');
select t.state_as('anon cannot insert', 'anon', '', '',
  $$insert into public.gallery_items(id,data) values ('GAL-anon', '{}')$$, '42501');

-- ------------------------------------------------------------------ video row constraints
select t.state_as('video: youtube id accepted', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.videos(id,data) values ('VID-yt', '{"provider":"youtube","videoId":"dQw4w9WgXcQ","thumbnailPath":"videos/thumbnails/11111111-2222-3333-4444-555555555555.jpg"}')$$, '00000');
select t.state_as('video: vimeo numeric id accepted', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.videos(id,data) values ('VID-vm', '{"provider":"vimeo","videoId":"123456789"}')$$, '00000');
select t.state_as('video: unknown provider rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.videos(id,data) values ('VID-b1', '{"provider":"dailymotion","videoId":"x7tgad0"}')$$, '23514');
select t.state_as('video: 12-char youtube id rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.videos(id,data) values ('VID-b2', '{"provider":"youtube","videoId":"dQw4w9WgXcQQ"}')$$, '23514');
select t.state_as('video: videoId without provider rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.videos(id,data) values ('VID-b3', '{"videoId":"dQw4w9WgXcQ"}')$$, '23514');
select t.state_as('video: provider without videoId rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.videos(id,data) values ('VID-b4', '{"provider":"youtube"}')$$, '23514');
select t.state_as('video: vimeo alphabetic id rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.videos(id,data) values ('VID-b5', '{"provider":"vimeo","videoId":"abcdefgh"}')$$, '23514');
select t.state_as('video: youtube id with markup rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.videos(id,data) values ('VID-b6', '{"provider":"youtube","videoId":"<script>aaa"}')$$, '23514');
select t.state_as('video: thumbnailPath outside videos/thumbnails rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.videos(id,data) values ('VID-b7', '{"thumbnailPath":"videos/11111111-2222-3333-4444-555555555555.jpg"}')$$, '23514');
select t.state_as('video: legacy url-only row still accepted', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.videos(id,data) values ('VID-legacy2', '{"title":"V2","category":"Highlight Reel","url":"https://youtu.be/dQw4w9WgXcQ"}')$$, '00000');

-- ------------------------------------------------------------------ storage policies
insert into storage.buckets (id, name, public) values ('media','media',true) on conflict do nothing;
\set SU 'aaaaaaaa-0000-0000-0000-000000000001'
create function t.up(label text, who text, aal text, p text, expect text) returns void language plpgsql as $$
begin
  perform t.state_as(label, 'authenticated', who, aal,
    format('insert into storage.objects(bucket_id,name) values (%L,%L)', 'media', p), expect);
end $$;
select t.up('storage: new gallery original accepted', :'SU', 'aal2', 'gallery/2026/originals/11111111-2222-3333-4444-555555555555.webp', '00000');
select t.up('storage: new gallery thumbnail accepted', :'SU', 'aal2', 'gallery/2026/thumbnails/11111111-2222-3333-4444-555555555555.webp', '00000');
select t.up('storage: video thumbnail accepted', :'SU', 'aal2', 'videos/thumbnails/22222222-2222-3333-4444-555555555555.jpg', '00000');
select t.up('storage: notice pdf accepted', :'SU', 'aal2', 'notices/33333333-2222-3333-4444-555555555555.pdf', '00000');
select t.up('storage: LEGACY flat uuid path still accepted', :'SU', 'aal2', 'gallery/44444444-2222-3333-4444-555555555555.jpg', '00000');
select t.up('storage: LEGACY flat 32-hex path still accepted', :'SU', 'aal2', 'events/0123456789abcdef0123456789abcdef.png', '00000');
select t.up('storage: path traversal rejected', :'SU', 'aal2', 'gallery/2026/originals/../../../notices/x.jpg', '42501');
select t.up('storage: traversal after valid-looking name rejected', :'SU', 'aal2', 'gallery/2026/originals/11111111-2222-3333-4444-555555555555.jpg/../../x', '42501');
select t.up('storage: executable extension rejected', :'SU', 'aal2', 'gallery/2026/originals/55555555-2222-3333-4444-555555555555.exe', '42501');
select t.up('storage: svg extension rejected', :'SU', 'aal2', 'gallery/2026/originals/66666666-2222-3333-4444-555555555555.svg', '42501');
select t.up('storage: unknown top folder rejected', :'SU', 'aal2', 'private/77777777-2222-3333-4444-555555555555.jpg', '42501');
select t.up('storage: pdf not allowed in gallery', :'SU', 'aal2', 'gallery/2026/originals/88888888-2222-3333-4444-555555555555.pdf', '42501');
select t.up('storage: uppercase/guessable name rejected', :'SU', 'aal2', 'gallery/2026/originals/MYPHOTO.jpg', '42501');
select t.up('storage: absurd year rejected', :'SU', 'aal2', 'gallery/1999/originals/99999999-2222-3333-4444-555555555555.jpg', '42501');
select t.up('storage: staff WITHOUT 2FA (aal1) rejected', :'SU', 'aal1', 'gallery/2026/originals/aaaaaaaa-2222-3333-4444-555555555555.jpg', '42501');
select t.up('storage: signed-in non-staff rejected', 'bbbbbbbb-0000-0000-0000-000000000002', 'aal2', 'gallery/2026/originals/bbbbbbbb-2222-3333-4444-555555555555.jpg', '42501');
select t.state_as('storage: anon upload rejected', 'anon', '', '', $$insert into storage.objects(bucket_id,name) values ('media','gallery/2026/originals/cccccccc-2222-3333-4444-555555555555.jpg')$$, '42501');
select t.state_as('storage: wrong bucket rejected', 'authenticated', :'SU', 'aal2', $$insert into storage.objects(bucket_id,name) values ('other','gallery/2026/originals/dddddddd-2222-3333-4444-555555555555.jpg')$$, '42501');
select t.count_as('storage: anon cannot list objects', 'anon', '', '', 'select name from storage.objects', 0);
select t.count_as('storage: staff can list objects', 'authenticated', :'SU', 'aal2', 'select name from storage.objects', 6);
select t.rows_as('storage: staff cannot overwrite/rename (objects immutable)', 'authenticated', :'SU', 'aal2',
  $$update storage.objects set name = 'gallery/2026/originals/eeeeeeee-2222-3333-4444-555555555555.jpg' where name like 'gallery/2026/originals/1111%'$$, 0);
select t.rows_as('storage: staff delete still works', 'authenticated', :'SU', 'aal2',
  $$delete from storage.objects where name = 'notices/33333333-2222-3333-4444-555555555555.pdf'$$, 1);
select t.rows_as('storage: non-staff cannot delete', 'authenticated', 'bbbbbbbb-0000-0000-0000-000000000002', 'aal2',
  $$delete from storage.objects where name like 'gallery/%'$$, 0);

-- ------------------------------------------------------------------ keyset pagination correctness + index usage
-- 6,000 rows with heavy created_at ties (the case that breaks naive pagination).
insert into public.gallery_items (id, data, created_at)
select 'GAL-bulk-' || lpad(g::text, 5, '0'),
       jsonb_build_object('title', 't' || g, 'category', (array['Campus Heritage','Techfest','Centenary','Alumni'])[1 + g % 4]),
       timestamptz '2026-01-01 00:00:00+00' + ((g / 10) * interval '1 minute')
from generate_series(1, 6000) g;
analyze public.gallery_items;

create function t.walk(cat text, page int, use_or boolean) returns text[] language plpgsql as $$
declare ids text[] := '{}'; c_ts timestamptz; c_id text; r record; got int; guard int := 0;
begin
  loop
    got := 0; guard := guard + 1; exit when guard > 2000;
    for r in
      select id, created_at from public.gallery_items
      where (cat is null or category = cat)
        and (c_ts is null or case when use_or
                  then (created_at < c_ts or (created_at = c_ts and id < c_id))   -- PostgREST or=() form
                  else (created_at, id) < (c_ts, c_id) end)
      order by created_at desc, id desc limit page
    loop ids := ids || r.id; c_ts := r.created_at; c_id := r.id; got := got + 1; end loop;
    exit when got < page;
  end loop;
  return ids;
end $$;

select t.check('keyset walk (all, page 12, tuple form) = full ordered set, no dup, no gap',
  t.walk(null, 12, false) = (select array_agg(id order by created_at desc, id desc) from public.gallery_items),
  (select cardinality(t.walk(null, 12, false))::text || ' ids'));
select t.check('keyset walk (all, page 12, OR form) identical to tuple form', t.walk(null, 12, true) = t.walk(null, 12, false));
select t.check('keyset walk (category, page 17) = category ordered set',
  t.walk('Techfest', 17, true) = (select array_agg(id order by created_at desc, id desc) from public.gallery_items where category = 'Techfest'));
select t.check('keyset walk has no duplicates', (select count(*) = count(distinct x) from unnest(t.walk(null, 7, true)) x));

create function t.plan(r text, sub text, aal text, q text) returns text language plpgsql as $$
declare l text; out text := '';
begin
  perform t.act(r, sub, aal);
  for l in execute 'explain ' || q loop out := out || l || E'\n'; end loop;
  reset role; return out;
end $$;

select t.check('anon first-page query uses keyset index, no Sort',
  t.plan('anon', '', '', $$select id,data from public.gallery_items order by created_at desc, id desc limit 12$$) ~ 'gallery_items_keyset_idx'
  and t.plan('anon', '', '', $$select id,data from public.gallery_items order by created_at desc, id desc limit 12$$) !~ 'Sort',
  t.plan('anon', '', '', $$select id,data from public.gallery_items order by created_at desc, id desc limit 12$$));
select t.check('anon next-page query (cursor) uses keyset index, no Sort',
  t.plan('anon', '', '', $$select id,data from public.gallery_items where (created_at < '2026-01-02' or (created_at = '2026-01-02' and id < 'GAL-bulk-03000')) order by created_at desc, id desc limit 12$$) ~ 'gallery_items_keyset_idx'
  and t.plan('anon', '', '', $$select id,data from public.gallery_items where (created_at < '2026-01-02' or (created_at = '2026-01-02' and id < 'GAL-bulk-03000')) order by created_at desc, id desc limit 12$$) !~ 'Sort');
-- common category (25% of rows): planner may walk the main keyset index; either way it must be sort-free
select t.check('anon common-category query uses a keyset index, no Sort',
  t.plan('anon', '', '', $$select id,data from public.gallery_items where category = 'Techfest' order by created_at desc, id desc limit 12$$) ~ 'keyset_idx'
  and t.plan('anon', '', '', $$select id,data from public.gallery_items where category = 'Techfest' order by created_at desc, id desc limit 12$$) !~ 'Sort',
  t.plan('anon', '', '', $$select id,data from public.gallery_items where category = 'Techfest' order by created_at desc, id desc limit 12$$));
-- WORST CASE for the main keyset index: a rare category whose rows are all OLD, so a filter-scan would
-- have to walk every newer row. With the real category column + index it must touch only a handful.
insert into public.gallery_items (id, data, created_at)
select 'GAL-old-' || lpad(g::text, 4, '0'), '{"title":"old","category":"OldRare"}',
       timestamptz '2020-01-01 00:00:00+00' + (g * interval '1 minute') from generate_series(1, 300) g;
analyze public.gallery_items;
select t.check('anon rare+OLD category: category index, no Sort, no mass filtering',
  t.plan('anon', '', '', $$(analyze, costs off, timing off) select id,data from public.gallery_items where category = 'OldRare' order by created_at desc, id desc limit 12$$) ~ 'gallery_items_category_keyset_idx'
  and t.plan('anon', '', '', $$(analyze, costs off, timing off) select id,data from public.gallery_items where category = 'OldRare' order by created_at desc, id desc limit 12$$) !~ 'Sort'
  and t.plan('anon', '', '', $$(analyze, costs off, timing off) select id,data from public.gallery_items where category = 'OldRare' order by created_at desc, id desc limit 12$$) !~ 'Rows Removed by Filter: [0-9]{3,}',
  t.plan('anon', '', '', $$(analyze, costs off, timing off) select id,data from public.gallery_items where category = 'OldRare' order by created_at desc, id desc limit 12$$));
-- regression guard for the finding itself: the jsonb-expression form is NOT index-served under RLS
select t.check('(documented) jsonb-expression category filter is not index-served for anon',
  t.plan('anon', '', '', $$(analyze, costs off, timing off) select id from public.gallery_items where data ->> 'category' = 'OldRare' order by created_at desc, id desc limit 12$$) ~ 'Rows Removed by Filter: [0-9]{3,}');
select t.check('category column is generated from data, clients cannot set it',
  (select attgenerated = 's' from pg_attribute where attrelid = 'public.gallery_items'::regclass and attname = 'category'));
select t.state_as('gallery: client cannot write the generated category column', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into public.gallery_items(id,data,category) values ('GAL-gen', '{}', 'x')$$, '428C9');
insert into public.videos (id, data, created_at)
select 'VID-bulk-' || lpad(g::text, 5, '0'), jsonb_build_object('title','v','category',(array['Highlight Reel','Teaser','Centenary'])[1 + g % 3]),
       timestamptz '2026-01-01 00:00:00+00' + (g * interval '1 minute') from generate_series(1, 3000) g;
analyze public.videos;
select t.check('anon video category query uses a keyset index, no Sort',
  t.plan('anon', '', '', $$select id,data from public.videos where category = 'Teaser' order by created_at desc, id desc limit 12$$) ~ 'videos_(category_)?keyset_idx'
  and t.plan('anon', '', '', $$select id,data from public.videos where category = 'Teaser' order by created_at desc, id desc limit 12$$) !~ 'Sort');
select t.check('old single-column indexes removed, new ones present',
  (select count(*) from pg_indexes where schemaname = 'public' and indexname in ('gallery_items_created_idx','videos_created_idx')) = 0
  and (select count(*) from pg_indexes where schemaname = 'public' and indexname in
       ('gallery_items_keyset_idx','videos_keyset_idx','gallery_items_category_keyset_idx','videos_category_keyset_idx')) = 4);

-- ------------------------------------------------------------------ rollback, then re-apply
create table t.before as select (select count(*) from public.gallery_items) as g, (select count(*) from public.videos) as v;
\i :r006
select t.check('rollback: constraints removed', (select count(*) from pg_constraint where conname in ('gallery_items_media_fields','videos_media_fields')) = 0);
select t.check('rollback: original policy names restored',
  (select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'public' and tablename = 'gallery_items')
    = array['public read','staff delete','staff insert','staff update']);
select t.check('rollback: storage policies restored (update policy back)',
  (select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'staff%media')
    = array['staff delete media','staff list media','staff update media','staff upload media']);
select t.check('rollback: derived category column removed', not exists (select 1 from pg_attribute where attrelid = 'public.gallery_items'::regclass and attname = 'category' and not attisdropped));
select t.check('rollback: helper functions removed', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname in ('media_path_kind','json_int_ok','json_bool_ok')) = 0);
select t.count_as('rollback: anon sees drafts again (original behaviour)', 'anon', '', '', $$select id from public.gallery_items where id = 'GAL-draft'$$, 1);
select t.state_as('rollback: legacy upload works', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into storage.objects(bucket_id,name) values ('media','gallery/ffffffff-2222-3333-4444-555555555555.jpg')$$, '00000');
select t.check('rollback: no content rows lost',
  (select count(*) from public.gallery_items) = (select g from t.before) and (select count(*) from public.videos) = (select v from t.before),
  (select g || ' gallery / ' || v || ' videos before' from t.before));
\i :m006
select t.count_as('re-apply: draft hidden from anon again', 'anon', '', '', $$select id from public.gallery_items where id = 'GAL-draft'$$, 0);
select t.state_as('re-apply: traversal still rejected', 'authenticated', 'aaaaaaaa-0000-0000-0000-000000000001', 'aal2',
  $$insert into storage.objects(bucket_id,name) values ('media','gallery/../x.jpg')$$, '42501');

\o
-- ------------------------------------------------------------------ report
select n, case when ok then 'PASS' else 'FAIL' end as result, name, case when ok then '' else detail end as detail from t.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed, count(*) as total from t.results;
do $$ begin
  if exists (select 1 from t.results where not ok) then raise exception 'SQL TESTS FAILED'; end if;
end $$;
