-- READ-ONLY checks for migration 010. Safe to run in the Supabase SQL Editor before and after applying.
-- Expected AFTER 010: every row below shows ok = true.
with checks(tbl, col, expected) as (values
  ('notices','id',true),('notices','data',true),('notices','created_at',true),('notices','updated_at',true),
  ('notices','created_by',false),('notices','updated_by',false),
  ('events','id',true),('events','data',true),('events','created_at',true),('events','updated_at',true),
  ('events','created_by',false),('events','updated_by',false),
  ('gallery_items','id',true),('gallery_items','data',true),('gallery_items','created_at',true),
  ('gallery_items','updated_at',true),('gallery_items','category',true),
  ('gallery_items','created_by',false),('gallery_items','updated_by',false),
  ('videos','id',true),('videos','data',true),('videos','created_at',true),
  ('videos','updated_at',true),('videos','category',true),
  ('videos','created_by',false),('videos','updated_by',false),
  ('site_settings','id',true),('site_settings','data',true),('site_settings','updated_at',true),
  ('site_settings','updated_by',false)
)
select tbl, col, expected,
       has_column_privilege('anon', format('public.%I', tbl), col, 'SELECT') as anon_can_select,
       has_column_privilege('anon', format('public.%I', tbl), col, 'SELECT') = expected as ok
from checks order by ok, tbl, col;

-- Staff must be unaffected: expect true for all rows.
select tbl, has_table_privilege('authenticated', format('public.%I', tbl), 'SELECT') as authenticated_table_select
from (values ('notices'),('events'),('gallery_items'),('videos'),('site_settings')) v(tbl);
