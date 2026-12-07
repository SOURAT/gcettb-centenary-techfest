# System Architecture

## 1. System Overview

GCETTB Centenary TechFest is a browser-based public information portal with a protected Maintainer Console.

The active frontend is located at `partner-ui/gcettb1/`. Supabase provides authentication, database access, Row Level Security (RLS), Storage and the administrative Edge Function.

### High-level architecture

Public Visitor / Authorized Staff
    |
    v
Browser Application: partner-ui/gcettb1/
    |
    +-- api.js
    +-- store.js
    +-- media.js
    +-- tf-bridge.js
    |
    v
Supabase Platform
    +-- Supabase Auth
    +-- PostgreSQL and RLS
    +-- Storage (media bucket)
    +-- Edge Function (admin-users)

Administrator user-management requests are handled by the `admin-users` Edge Function.

## 2. Repository Components

### Active frontend

Path: `partner-ui/gcettb1/`

- `index.html` — public website and Maintainer Console.
- `style.css` — application styling.
- `assets/js/api.js` — frontend API integration.
- `assets/js/store.js` — application content and state management.
- `assets/js/media.js` — media-related frontend functionality.
- `assets/js/tf-bridge.js` — backend bridge and persistence operations.
- `assets/vendor/qrcode.js` — bundled QR-code library.
- `tests/` — bridge, mutation and XSS regression tests.
- `standalone-single-file.html` — standalone build; release status requires separate assessment.

### Supabase backend

Path: `backend/supabase/`

- `migrations/` — schema, access-control, Storage and media-related SQL files.
- `functions/admin-users/` — administrator-only user-management Edge Function.
- `maintenance/` — maintenance and rollback SQL scripts.
- `maintenance/deferred/` — deferred database changes.
- `maintenance/superseded/` — superseded SQL drafts.
- `tests/` — SQL regression tests and test runner.
- `bootstrap_admin.sql` — initial administrator bootstrap procedure.

## 3. Frontend Responsibilities

### API integration
`assets/js/api.js` provides the frontend's Supabase-facing API integration.

### Application state
`assets/js/store.js` manages application data and state used by the public website and Maintainer Console.

### Media handling
`assets/js/media.js` contains media-related frontend functionality.

### Backend bridge
`assets/js/tf-bridge.js` coordinates persistent backend operations.

Important mutation protections include:

- Optimistic concurrency using the record's `updated_at` value.
- Conditional updates and deletes to detect stale writes.
- Diagnosis of zero-row mutation results.
- Media cleanup only after a confirmed successful write.
- A live reference check before deleting an object.
- Fail-closed behavior when a write or reference check is ambiguous.
- Validation of media paths, attachment filenames and video source URLs.

These protections must be preserved when modifying the bridge.

## 4. Authentication and Authorization

Supabase Auth authenticates staff accounts.

Protected staff operations require:

- An authenticated user.
- An active staff profile.
- An authorized role.
- The required MFA assurance level.
- Completion of the required temporary-password change flow where applicable.

The application distinguishes Maintainer and Administrator capabilities.

Administrator-only user-management operations are handled through the `admin-users` Edge Function, which performs server-side authorization checks.

The browser interface is not the security boundary. Supabase RLS, database privileges and server-side checks are authoritative.

## 5. Database and Data Access

PostgreSQL stores application content and staff-related records.

Content entities include:

- Notices
- Events
- Gallery items
- Videos
- Site settings

The database also includes staff profiles and audit records.

Public visitors receive access to published content through database policies. Protected records and write operations are restricted by database privileges and RLS policies.

The `private` schema contains helper functions used by authorization policies and is not intended as a public application API.

## 6. Media Storage

The configured Supabase Storage bucket is named `media`.

Content records store media references rather than embedding uploaded files as Base64 content.

The bucket is configured as public for direct object URL access. Anyone who obtains a valid object URL may be able to read that object. It must not be used for confidential files.

Storage policies control authenticated listing, uploading and other permitted operations.

Media paths and upload metadata are validated. The frontend and database must continue to enforce their respective validation rules.

## 7. Migration History and Safety

Migration filenames do not, by themselves, define the production execution sequence.

The repository contains recovered migration files, duplicate numeric prefixes and superseded drafts.

Important distinctions:

- `002_access_control.sql` and `002_rls_and_grants.sql` are separate files with the same numeric prefix.
- `006_site_photos.sql` and `007_media_pagination_and_paths.sql` were recovered from the live migration ledger.
- `006_media_pagination_security.sql` is a superseded draft that was never applied. It now lives only in `maintenance/superseded/` (the duplicate in `migrations/` was removed).
- `010_harden_anon_grants.sql` has been applied to production and verified (anon column-level SELECT only).
- `011_drop_legacy_duplicate_objects.sql` is a no-op on production (maintenance/004 already ran). It exists so a fresh replay of `migrations/` does not keep `002_access_control.sql`'s `<table>_public_read using (true)` policies, which would bypass `isPublished`. It has NOT been applied to production or added to its ledger.
- `008_category_column_and_media_fields.sql` has been applied and production-verified.
- `009_immutable_media_objects.sql` remains deferred and has not been approved for production application.

Never apply migrations by blindly executing every SQL file in filename order. Verify the live migration ledger, inspect the intended change and obtain explicit approval before production schema changes.

The rollback scripts are separate maintenance artifacts. Their existence does not establish that a rollback is safe to execute.

## 8. Testing Architecture

Frontend regression tests:

`partner-ui/gcettb1/tests/`

Backend SQL tests:

`backend/supabase/tests/`

The test suites cover bridge behavior, mutation safety, XSS protections and database constraints or policies.

Tests against a local mock or SQL test environment do not replace production verification.

## 9. Deployment Boundary

The frontend source and backend configuration are maintained separately.

A successful local test run does not establish that a production deployment is complete.

Record these states independently:

1. Source changes completed.
2. Automated tests passed.
3. Release archive verified.
4. Frontend deployed.
5. Live application smoke tests passed.
6. Separately approved database changes applied and verified.

Production deployment and database changes require explicit authorization.
