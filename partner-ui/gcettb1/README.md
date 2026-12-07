# GCETTB Centenary TechFest — Active Frontend

This is the active Supabase-backed frontend for the Government College of
Engineering & Textile Technology, Berhampore Centenary TechFest.

## Application files

- `index.html` — public website and Maintainer Console
- `style.css` — application styles
- `assets/js/api.js` — Supabase API integration
- `assets/js/store.js` — application state and content handling
- `assets/js/media.js` — media upload and delivery helpers
- `assets/js/tf-bridge.js` — persistence bridge and mutation safeguards
- `assets/vendor/qrcode.js` — bundled QR-code library
- `tests/` — bridge, mutation and XSS regression tests

The active application uses Supabase for persistent published content,
authentication, database access and media storage. Browser `localStorage`
is not the published-content database.

`standalone-single-file.html` is a legacy static design demo. It is retained
for reference and is not the active Supabase-integrated application.

## Run locally

From the repository root:

    python3 -m http.server 5500

Open:

    http://localhost:5500/partner-ui/gcettb1/

Do not open the HTML file directly with a `file://` URL; use the local server.

## Frontend regression tests

Run from the repository root:

    node.exe partner-ui/gcettb1/tests/bridge.test.js
    node.exe partner-ui/gcettb1/tests/mutation.test.js
    node.exe partner-ui/gcettb1/tests/xss.test.js

On the current Windows/WSL setup, use `node.exe` because Linux `node` is not
installed in the WSL environment.

## Backend tests

The disposable PostgreSQL test suite is:

    bash backend/supabase/tests/run.sh

See `../../docs/README.md` and the canonical documentation for architecture,
security boundaries, migration status and release requirements.
