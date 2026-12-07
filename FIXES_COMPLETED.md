# GCETTB Centenary TechFest: Supabase / Deployment Fixes Completed

Date: 7 December 2026
Based on: the audit report of 7 Dec 2026 and the repository snapshot at commit `59dc6db`.
Supabase project: SOURAT's Project (`bigucapnmkjzfbrstzfs`, ap-southeast-2)

Legend: **PRODUCTION** = changed on the live Supabase project. **REPO ONLY** = written in the codebase, not pushed or deployed.

---

## 1. Fixes completed

| # | Audit finding | Fix | Where | Status |
|---|---|---|---|---|
| 1 | `anon` can read `created_by` / `updated_by` (staff UUIDs) through PostgREST (Open Endpoints, High) | Migration **010** revokes table-level SELECT from `anon` and re-grants column-level SELECT only. Staff (`authenticated`) keep table-level SELECT. | `backend/supabase/migrations/010_harden_anon_grants.sql`, `maintenance/010_rollback.sql`, `maintenance/010_verify.sql` | **PRODUCTION** (applied and verified) |
| 2 | B-04: fresh replay keeps `<table>_public_read using (true)` policies, which would bypass `isPublished` | New idempotent migration **011** drops the legacy duplicate policies, the duplicate function and neutralises the legacy bucket. It is a no-op on production (checked read-only). | `backend/supabase/migrations/011_drop_legacy_duplicate_objects.sql` | **REPO ONLY** |
| 3 | B-04: duplicate migration numbers (`006_*`) | Removed the never-applied duplicate `migrations/006_media_pagination_security.sql` (byte-identical copy kept in `maintenance/superseded/`) and its stale test `tests/006.test.sql`. `tests/run.sh` now replays 011. | `backend/supabase/migrations/`, `backend/supabase/tests/run.sh` | **REPO ONLY** |
| 4 | B-11: partial-failure drift in `admin-users`; swallowed audit and MFA errors; `set_active` with a missing field silently deactivated the account | Deactivate cuts DB access first, then bans; reactivate unbans first and re-bans on failure; `active` must be an explicit boolean; password reset keeps the order that the temp-hash trigger needs but retries once and reports partial state; MFA reset no longer reports success when a factor remains; audit failures are logged and flagged with `audit_warning`. | `backend/supabase/functions/admin-users/index.ts` | **REPO ONLY** (not deployed) |
| 5 | Vercel publishes `tests/`, `README.md` and `standalone-single-file.html` | New `scripts/build-dist.js` copies only `index.html`, `style.css` and `assets/` into `dist/`; `vercel.json` publishes `dist`. | `scripts/build-dist.js`, `vercel.json` | **REPO ONLY** |
| 6 | Missing HTTP security headers | `vercel.json` sets HSTS (no preload), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`. No BOM. | `vercel.json` | **REPO ONLY** |
| 7 | Legacy `techfest-media` bucket | Deleted in the Dashboard by you. Verified: only `media` remains, with its 3 files intact. | Supabase Storage | **PRODUCTION** (done by you, verified by me) |
| 8 | `admin-users` JWT verification | Verified through the connector: function is ACTIVE with `verify_jwt = true`. No change needed. | Supabase Edge Functions | **PRODUCTION** (verified only) |
| 9 | Wildcard CORS fallback and open signups | `ALLOWED_ORIGINS` secret and "Allow new users to sign up = off" were set by you in the Dashboard. I cannot read either value from here, so these are **not verified by me**. The code now logs a warning when `ALLOWED_ORIGINS` is empty. | Supabase Dashboard | Done by you, unverified |
| 10 | Docs out of date | `README.md`, `backend/README.md`, `docs/architecture.md`, `docs/memory.md` updated. | repo root, `backend/`, `docs/` | **REPO ONLY** |

## 2. How to apply the repo changes

Unzip `gcettb-latest-changes.zip` over your project root, then delete these two files by hand (the zip does not delete anything):

```
backend/supabase/migrations/006_media_pagination_security.sql
backend/supabase/tests/006.test.sql
```

Notes:
- The snapshot I worked from is commit `59dc6db`. Your `main` has since gained commit `37bd0df` (BOM fix in `vercel.json`). Take the `vercel.json` from this zip as-is.
- The zip contains only files I changed. It does not contain `.env`, `config.js` or any secret.
- Pushing to `main` triggers a Vercel auto-deploy. The output directory changes from `partner-ui/gcettb1` to `dist`, so check a Preview deployment first.

## 3. What was actually tested

- **Migration 010 on production:** column grants checked after applying (only the intended columns remain, staff table-level SELECT unchanged); the frontend's anonymous read patterns (keyset reads, category filter, `site_settings` read) ran successfully as `anon`; reading `created_by` and `select *` were denied (rolled-back test transaction).
- **Vercel build:** the full local build produced `dist/` with the 12 needed files and without `tests/`, `README.md` and `standalone-single-file.html`; `vercel.json` is valid JSON; `scripts/test-config-generator.js` passes.

## 4. What was NOT tested

- Migration 011, the new `tests/run.sh` chain and the SQL test suite: no local PostgreSQL was available. Run `bash backend/supabase/tests/run.sh` on your machine.
- The hardened `admin-users` function: syntax-checked only, not run under Deno, no unit tests, not deployed.
- A Vercel Preview or production deployment of the new build and headers.
- Supabase-backed smoke tests (auth, gallery, upload, pagination) after migration 010.

## 5. Known notes

- The live migration ledger lists versions up to 007 plus 010. The 008 objects exist in the database but 008 is not in the ledger. 011 is also not recorded.
- Migration 009 (immutable media objects) stays deferred until the smoke tests pass; its rollback file has a known policy-restoration mismatch to fix first.
- No Content-Security-Policy was added: the page uses the Tailwind CDN, inline scripts, unpkg and YouTube embeds, and it needs browser testing (ideally after pre-compiling Tailwind).

## 6. Still pending

**Needs you**
- Real phone number, email and website for the footer and FAQ (B-01); I will not invent them.
- Approve deleting the two test rows: `gallery_items` `GAL-mxc8x1z1-dj2r` ("sf") and `videos` `VID-mxc9030i-q0zn` ("fg"), plus their 3 files in `media`.
- Decide whether to deploy the hardened `admin-users` function (test on a throwaway maintainer account first) and whether to record 011 in the ledger.
- Run `tests/run.sh` locally and the live smoke tests.

**Needs doing**
- Frontend fixes: duplicate hero image (B-07), broken Tech Club logo (B-03), `gdg logo.png` rename (B-13), duplicate "02" section numbers (B-06), gallery thumbnails (B-08), footer label (B-14), `http` link (B-12).
- Optional: `backend/supabase/config.toml` (`verify_jwt = true`, `enable_signup = false`) for CLI deploys.
- Larger roadmap items (admin UI wiring, Vimeo embeds, editable site settings, Tailwind pre-compile, SEO tags, hero video compression) are untouched.
