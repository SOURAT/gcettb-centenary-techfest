-- Rollback of 010: restores the previous (post-002_rls_and_grants) state, i.e. TABLE-level SELECT for anon
-- on the five public content tables. Deletes nothing.
begin;
grant select on public.notices, public.events, public.gallery_items, public.videos, public.site_settings to anon;
notify pgrst, 'reload schema';
commit;
