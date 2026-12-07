-- 010: stop anonymous visitors from reading internal columns (created_by / updated_by staff UUIDs).
-- Cause: 002_rls_and_grants.sql granted TABLE-level SELECT to anon, which replaced the column-level
-- grants of 002_access_control.sql. This migration returns anon to column-level SELECT.
--
-- Scope / safety
--   * Only the `anon` role changes. `authenticated` (staff) keeps its table-level SELECT, so editors,
--     `Prefer: return=representation` and the audit trail behave exactly as before.
--   * RLS policies are untouched. No rows, constraints, indexes, functions or Storage policies change.
--   * The frontend's anonymous reads request explicit columns only (id, data, created_at, updated_at,
--     updated_at filters, category filters); none uses select=*.
--   * Independent of the deferred 009 (immutable media objects); either may be applied first.
--   * Idempotent. Rollback: maintenance/010_rollback.sql. Verify: maintenance/010_verify.sql.
--   * Needs migration 008 (the generated `category` column) to exist.
begin;

-- Revoking the table-level privilege also drops any column-level privileges, so re-grant exactly what is needed.
revoke select on public.notices, public.events, public.gallery_items, public.videos, public.site_settings from anon;

-- notices / events: no category column.
grant select (id, data, created_at, updated_at) on public.notices, public.events to anon;

-- gallery / videos: `category` is the generated column used for index-served category feeds (008).
grant select (id, data, created_at, updated_at, category) on public.gallery_items, public.videos to anon;

-- site_settings has NO created_at or created_by column; its key column is the boolean id.
grant select (id, data, updated_at) on public.site_settings to anon;

-- Ask PostgREST to refresh its schema cache so the new privileges are picked up immediately.
notify pgrst, 'reload schema';

commit;
