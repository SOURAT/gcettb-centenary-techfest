# Implementation Plan

## 1. Project Objective

Complete, secure, test, document and release the GCETTB Centenary TechFest portal.

The active application is located at `partner-ui/gcettb1/`.

The backend is powered by Supabase.

## 2. Current Project Status

### Completed

- Public website and Maintainer Console implementation.
- Supabase authentication and role-based authorization.
- PostgreSQL RLS policies.
- Supabase Storage integration.
- Backend bridge implementation.
- Optimistic concurrency protection.
- Safe media cleanup and reference checks.
- Frontend input validation and XSS hardening.
- Media pagination and metadata improvements.
- Production migration 008 applied and verified.
- Frontend bridge, mutation and XSS regression tests.
- Backend SQL regression tests.
- Initial project requirements documentation.
- System architecture documentation.
- Technology stack documentation.

### Latest recorded test results

| Test suite | Result |
|---|---:|
| Bridge tests | 157 checks passed |
| Mutation tests | 14/14 mutants caught |
| XSS tests | 39 passed, 0 failed |
| Backend SQL tests | 132 passed, 0 failed |

These results represent the latest recorded runs, not a claim that tests have been rerun during this documentation phase.

## 3. Remaining Implementation Phases

### Phase 1 — Documentation Consolidation

- Complete the six canonical project documents.
- Consolidate useful information from existing documentation.
- Update outdated setup instructions and file references.
- Update the documentation index.
- Preserve historical and operational information.
- Verify that release packaging includes the required documents.

### Phase 2 — Frontend and Backend Security Review

- Review frontend rendering and input-validation paths.
- Preserve URL and media-path validation.
- Preserve optimistic concurrency protections.
- Verify safe media cleanup behavior.
- Review Supabase RLS and database privileges.
- Review administrative Edge Function authorization.
- Assess remaining CSP and third-party CDN risks.
- Verify production backup and recovery arrangements.

### Phase 3 — Deferred Migration 009 Review

File:

`backend/supabase/maintenance/deferred/009_immutable_media_objects.sql`

Objectives:

- Review the immutable-media-object policy change.
- Correct and review the rollback script.
- Verify that rollback preserves the stricter upload-path validation introduced by migration 008.
- Test the migration and rollback in a safe environment.
- Confirm frontend compatibility.

Migration 009 is deferred. Do not apply it to production without separate review and explicit approval.

### Phase 4 — Frontend Deployment Preparation

- Confirm the production frontend configuration.
- Verify that generated configuration files and secrets are excluded from release archives.
- Run the complete frontend regression suite.
- Run the backend SQL test suite.
- Build and verify the release ZIP.
- Review the final source changes before GitHub publication.

### Phase 5 — Deployment and Live Verification

- Coordinate Vercel deployment using the authorized deployment workflow.
- Verify the deployed public website.
- Verify staff authentication and MFA.
- Verify notices, events, gallery and videos.
- Verify media uploads and previews.
- Verify administrator workflows.
- Record live verification results separately from local test results.

### Phase 6 — Production Database Changes

- Review any pending production database changes.
- Confirm the exact migration and rollback scripts.
- Obtain explicit approval before execution.
- Verify production behavior after an approved change.
- Record the migration and verification evidence.

## 4. Performance and Reliability Work

Remaining areas for review:

- Browser performance and media loading.
- CDN caching behavior.
- Pagination under realistic data volumes.
- Upload reliability and error handling.
- Database query performance.
- Controlled load testing.

Load tests must use an agreed test environment and traffic limits. Do not run unapproved stress tests against production.

## 5. Release Acceptance Criteria

A release candidate is ready when:

- All six canonical documents are present.
- Frontend regression tests pass.
- Backend SQL tests pass.
- Security-sensitive changes have been reviewed.
- The release ZIP passes integrity and secret-scanning checks.
- Required files are present.
- No prohibited credentials or generated configuration files are included.
- Deployment configuration has been reviewed.

A production release is complete only after deployment and live smoke tests are verified.

## 6. Change Management Rules

- Make small, reviewable changes.
- Preserve working behavior unless a change is intentional.
- Avoid unrelated modifications during security fixes.
- Never apply production migrations without explicit approval.
- Never expose privileged credentials.
- Keep rollback procedures reviewed and tested.
- Record important decisions and verification results in `memory.md`.

## 7. Test runner and migration verification notes

The backend test entry point is `backend/supabase/tests/run.sh`. It builds a
temporary PostgreSQL database, replays the recorded pre-008 chain, then invokes
`backend/supabase/tests/008.test.sql`. That SQL suite exercises 008 and its
rollback, followed by deferred 009 and its rollback. This is disposable local
database testing; it does not apply either migration to production.

The 009 rollback currently has a known policy-restoration mismatch: it restores
the `staff update media` policy using `private.is_media_path`, whereas the
stricter upload-path validation introduced by 008 uses
`private.is_upload_path`. Do not apply 009 or run its rollback in production.
Correct and independently test both directions in a safe environment first.

The frontend regression suites are `bridge.test.js`, `mutation.test.js` and
`xss.test.js` under `partner-ui/gcettb1/tests/`. Their mock-based results do not
replace real-browser and live-service verification.
