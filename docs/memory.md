# Project Memory and Handover

Last updated: 2026-12-07

## 1. Project Identity

Project: GCETTB Centenary TechFest
Institution: Government College of Engineering and Textile Technology, Berhampore
Centenary: 1927–2027

Primary application: partner-ui/gcettb1/
Project root: /mnt/c/Documents/gcettb-centenary-techfest
Local preview: http://localhost:5500/partner-ui/gcettb1/

## 2. Current Project State

The project contains a public-facing institutional event portal and a Maintainer Publishing Console.

Main frontend files:
- partner-ui/gcettb1/index.html
- partner-ui/gcettb1/style.css
- partner-ui/gcettb1/assets/js/api.js
- partner-ui/gcettb1/assets/js/store.js
- partner-ui/gcettb1/assets/js/media.js
- partner-ui/gcettb1/assets/js/tf-bridge.js

Backend:
- Supabase PostgreSQL
- Supabase Auth
- Row Level Security
- Supabase Storage
- Supabase Edge Function: admin-users

The application supports notices, events, gallery media, videos and partner information.

## 3. Canonical Documentation

The maintained documentation set is:

1. docs/project_requirements.md
2. docs/architecture.md
3. docs/tech_stack.md
4. docs/implementation_plan.md
5. docs/design.md
6. docs/memory.md

These documents should remain the primary project documentation.

Preserve useful operational, security, database, testing and deployment information from older documents before archiving them.

## 4. Technical and Design Decisions

- Keep the active frontend under partner-ui/gcettb1/.
- Use the existing Supabase integration.
- Keep privileged credentials out of frontend code and release archives.
- Use existing theme variables for new UI components.
- Preserve the royal-blue and brass institutional visual identity.
- Maintain both light and dark themes.
- Keep the interface responsive and accessible.
- Preserve mutation safety and optimistic concurrency protections.
- Validate untrusted content before rendering or persisting it.

## 5. Database Migration State

Migration filenames do not represent a simple sequential execution order. The live Supabase migration ledger is authoritative.

Known migration state:

- 001_core_schema.sql: core schema.
- 002_access_control.sql: recovered from the live migration ledger.
- 002_rls_and_grants.sql: applied after the access-control migration.
- 003_storage_media.sql: storage bucket and policies.
- 005_media_word_mime_types.sql: Word document MIME types.
- 006_media_pagination_security.sql: superseded draft; do not apply (lives in maintenance/superseded/ only).
- 006_site_photos.sql: recovered from the live migration ledger.
- 007_media_pagination_and_paths.sql: recovered from the live migration ledger.
- 008_category_column_and_media_fields.sql: applied to production and verified.
- 009_immutable_media_objects.sql: deferred and not authorized for production.
- 010_harden_anon_grants.sql: applied to production and verified.
- 011_drop_legacy_duplicate_objects.sql: repo-only, no-op on production; not applied.

The duplicate of the superseded 006_media_pagination_security.sql in migrations/ was removed after verifying it was byte-identical to the copy in maintenance/superseded/.

### Migration 008 verification

Previously recorded production verification:

- 12/12 object checks passed.
- 7/7 permission and index checks passed.
- 10 upload-path validator cases passed.
- Staff application smoke tests confirmed Gallery, Videos, Events and Notices loaded.

These are historical results, not a claim that tests were rerun on this date.

### Migration 009 restriction

Do not apply migration 009 or execute its rollback without explicit user approval.

The existing rollback requires review because its restored Storage policy may use the older private.is_media_path validator instead of the stricter private.is_upload_path validator introduced in migration 008.

Required before production consideration:

1. Review migration and rollback SQL.
2. Correct the rollback policy if necessary.
3. Test both scripts in a safe environment.
4. Verify frontend compatibility.
5. Deploy and smoke-test the updated frontend.
6. Obtain explicit approval before production execution.

Never execute migrations merely by sorting filenames.

## 6. Frontend Security Work

The active frontend has undergone source-level XSS hardening.

Recorded controls include:

- safeHttpUrl() for HTTP(S) and permitted same-origin relative URLs.
- safeImgSrc() for permitted image sources.
- Restricted data URL MIME types.
- Same-origin blob URL validation.
- An allowlist-based sanitizeNoticeHtml() implementation.
- Inert template parsing for untrusted HTML.
- Safe anchor URL restoration with noopener noreferrer.
- HTML-to-text conversion through inert template content.
- Escaped authentication labels and messages.
- Validation of administrative video source URLs.
- Defensive metadata fallbacks.
- Validation of notice attachment filenames.
- Validation of compressed-image upload data URLs.

This is source-level hardening, not a complete security certification.

Remaining areas for review include:

- Content Security Policy.
- Third-party CDN integrity and dependency pinning.
- Session token storage.
- Supabase password protection and CAPTCHA configuration.
- Backup and point-in-time recovery verification.
- Database security linter findings.
- Public Storage bucket exposure and intended access model.

Revalidate each item against the current implementation before treating it as an active defect.

## 7. Recorded Test Results

Latest recorded local test results:

| Test suite | Recorded result |
|---|---:|
| Bridge tests | 157 checks passed |
| Mutation tests | 14/14 mutants caught |
| XSS tests | 39 passed, 0 failed |
| Backend SQL tests | 132 passed, 0 failed |

Commands:

node.exe partner-ui/gcettb1/tests/bridge.test.js
node.exe partner-ui/gcettb1/tests/mutation.test.js
node.exe partner-ui/gcettb1/tests/xss.test.js
bash backend/supabase/tests/run.sh

Run these again before release. Do not treat historical results as current test execution.

## 8. Release Packaging

Release packaging script: scripts/package-release.py

Run with:

python3 scripts/package-release.py

The script excludes:

- .env and protected .env.* files, except .env.example.
- Generated JavaScript configuration files under assets.
- .git
- node_modules
- dist
- caches and logs
- backup/

It scans included text files for secret-looking values and verifies ZIP integrity and required files.

The script currently expects these legacy documentation files:

- backup/docs/SESSION_HANDOVER.md
- backup/docs/LAUNCH_STATUS.md
- backup/docs/TECHNICAL_DECISIONS.md

Update those requirements only after the six canonical documents are complete and documentation references have been consolidated.

Preserve the secret scan and archive integrity checks.

Never print, copy, stage or package secrets.

## 9. Development Environment

The project is maintained in WSL on Windows.

Windows Node is available as node.exe.
Linux node is not installed in the current environment. Use node.exe for JavaScript tests.

Start the local preview server:

cd /mnt/c/Documents/gcettb-centenary-techfest
python3 -m http.server 5500

Open:
http://localhost:5500/partner-ui/gcettb1/

## 10. Deployment and Git Status

No Vercel deployment has been completed in this workflow.

The user has a separate agent with Vercel access. Vercel deployment actions belong to that workflow.

Do not assume that the separate agent has Supabase access.

Before GitHub preparation:

- Check whether the project root is a Git repository.
- Inspect .gitignore.
- Review tracked and untracked files.
- Inspect the staged diff.
- Exclude secrets, generated configuration and private backups.

Do not push or deploy without the user's instruction.

## 11. Current Phase and Next Actions

Current phase: Phase 1 — Documentation and project-structure consolidation.

Remaining Phase 1 work:

1. Inspect older documentation and preserve useful information.
2. Update root and backend README files.
3. Update the active frontend README.
4. Find and update references to legacy documentation paths.
5. Archive redundant documentation safely.
6. Update release packaging requirements.
7. Verify all six canonical documents and internal links.
8. Run release packaging and inspect its result.
9. Run regression tests before formally closing Phase 1.

Phase 2 — Security and backend review:

- Review outstanding frontend security risks.
- Reassess database and Storage policies.
- Review migration 009 and its rollback.
- Do not make production database changes without explicit approval.

Phase 3 — Release readiness:

- Run regression tests.
- Verify the release archive.
- Prepare GitHub changes and review commits.

Phase 4 — Deployment:

- Coordinate frontend deployment through the user's separate Vercel workflow.
- Perform production smoke tests.

Phase 5 — Database changes:

- Consider migration 009 only after review, safe-environment testing and explicit approval.

## 12. Operating Rules for Future Work

- Give complete, copy-pasteable terminal commands in one code block.
- Include the working-directory change and verification in each command block.
- Work incrementally and verify before moving to the next task.
- Do not delete uncertain files; inspect and archive them where appropriate.
- Do not modify production SQL or database policies without explicit approval.
- Do not expose .env, credentials, service-role keys, bearer tokens or authentication headers.
- Do not claim tests, deployments or database changes succeeded unless results confirm success.
- Keep this document updated when verified project state changes.

## Historical documentation archive

The former uppercase documentation set has been preserved under `backup/docs/`.
Those files are historical snapshots, not current operating instructions. Some
contain superseded deployment states, test counts, security descriptions, and
migration status. Use the six lowercase canonical documents in `docs/` as the
current project documentation. The release packager intentionally excludes
`backup/`.
