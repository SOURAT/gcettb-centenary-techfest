# Supabase Backend

This directory contains the Supabase database, Storage and Edge Function
source used by the active application.

## Structure

- `supabase/migrations/` — schema, access-control and media SQL files
- `supabase/functions/admin-users/` — administrator-only user-management function
- `supabase/maintenance/` — maintenance and rollback SQL
- `supabase/maintenance/deferred/` — deferred database changes
- `supabase/maintenance/superseded/` — superseded SQL drafts
- `supabase/tests/` — disposable-database regression suite
- `supabase/bootstrap_admin.sql` — first-administrator bootstrap procedure

## Migration safety

**Do not apply every SQL file in filename order. Do not run `supabase db push`
as a substitute for reviewing the production migration ledger.**

The repository has duplicate numeric prefixes and recovered migration files.
The live Supabase migration ledger is authoritative.

Current production state:

- Migration 008 (`008_category_column_and_media_fields.sql`) has been applied
  and independently verified.
- Migration 009 (`009_immutable_media_objects.sql`) remains deferred and has
  not been approved for production.
- The 009 rollback has a policy-restoration mismatch that must be corrected
  and tested before 009 can be considered for production.

Any production database change requires explicit authorization and a reviewed
execution and rollback plan.

## Local SQL tests

The test runner is:

    bash backend/supabase/tests/run.sh

It creates a temporary local PostgreSQL database, replays the recorded
pre-008 migration chain, and executes `tests/008.test.sql`. That SQL test file
exercises migration 008, its rollback, deferred migration 009 and its rollback.
The runner requires the local PostgreSQL test environment described in the
canonical technology and implementation documents.

These tests are local disposable-database evidence, not production verification.

## Edge Function

The `admin-users` function must retain `verify_jwt=true`. Its server-side
authorization checks are part of the security boundary.

Never put a Supabase service-role key or secret key in frontend code.
