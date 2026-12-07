# Technology Stack

## 1. Project Overview

GCETTB Centenary TechFest uses a browser-based frontend and Supabase backend.

## 2. Frontend Technologies

- HTML5 — application structure.
- CSS3 — responsive styling.
- JavaScript — frontend logic.
- Tailwind CSS — utility styling.
- Lucide — interface icons.
- QRCode.js — QR-code generation.

Frontend directory: `partner-ui/gcettb1/`

Main files:
- `index.html`
- `style.css`
- `assets/js/api.js`
- `assets/js/store.js`
- `assets/js/media.js`
- `assets/js/tf-bridge.js`

## 3. Backend Technologies

- Supabase — backend platform.
- PostgreSQL — relational database.
- Supabase Auth — authentication.
- Row Level Security — authorization.
- Supabase Storage — media storage.
- Supabase Edge Functions — server-side operations.
- SQL — migrations, policies and tests.
- TypeScript — Edge Function implementation.

Backend directory: `backend/supabase/`

## 4. Authentication and Security

- Supabase Auth.
- TOTP-based multi-factor authentication.
- MFA assurance-level checks.
- PostgreSQL RLS policies.
- Server-side authorization.
- Input validation and output escaping.
- URL and media-path validation.
- Optimistic concurrency protection.
- Release archive secret scanning.

## 5. Media Infrastructure

Supabase Storage provides the `media` bucket.

Media functionality includes:
- Image uploads and previews.
- Video references and thumbnails.
- Notice attachments.
- Media path validation.
- Upload metadata validation.
- Safe cleanup of unreferenced objects.

The bucket is publicly readable through direct object URLs. Confidential files must not be stored there.

## 6. Development Tools

- Python 3 — local server and project scripts.
- Node.js — JavaScript regression tests.
- Bash — development commands.
- SQL test runner — backend tests.
- WSL Ubuntu — development environment.
- Windows Node (`node.exe`) — JavaScript tests in the current WSL setup.

## 7. Testing

Frontend tests:
`partner-ui/gcettb1/tests/`

- `bridge.test.js`
- `mutation.test.js`
- `xss.test.js`

Backend tests:
`backend/supabase/tests/`

- `run.sh`
- SQL regression tests and supporting fixtures.

## 8. Local Development

Start the local server:

`python3 -m http.server 5500`

Application URL:

`http://localhost:5500/partner-ui/gcettb1/`

Run frontend tests:

`node.exe partner-ui/gcettb1/tests/bridge.test.js`

`node.exe partner-ui/gcettb1/tests/mutation.test.js`

`node.exe partner-ui/gcettb1/tests/xss.test.js`

Run backend tests:

`bash backend/supabase/tests/run.sh`

## 9. Deployment Infrastructure

- Frontend hosting: Vercel.
- Backend platform: Supabase.
- Database: Supabase-managed PostgreSQL.
- Media storage: Supabase Storage.

Production credentials must remain outside public frontend source files and release archives.

A deployment is verified only after the live application passes its required smoke tests.

## 10. Technology Management Rules

- Preserve the existing architecture when introducing dependencies.
- Keep privileged credentials out of browser code.
- Verify dependency versions before upgrades.
- Test frontend and backend changes independently.
- Review migrations before production application.
- Keep deferred database changes separate from active migrations.
- Document major infrastructure changes.
