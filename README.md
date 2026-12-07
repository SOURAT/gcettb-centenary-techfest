# GCETTB Centenary TechFest

Project source for the Government College of Engineering & Textile Technology,
Berhampore Centenary TechFest portal.

## Active application

- Frontend: `partner-ui/gcettb1/`
- Supabase backend: `backend/supabase/`
- Project documentation: [`docs/README.md`](docs/README.md)

## Canonical documentation

- [Project Requirements](docs/project_requirements.md)
- [System Architecture](docs/architecture.md)
- [Technology Stack](docs/tech_stack.md)
- [Implementation Plan](docs/implementation_plan.md)
- [Design System](docs/design.md)
- [Project Memory and Handover](docs/memory.md)

Historical documentation snapshots are preserved in `backup/docs/`. They may
contain obsolete instructions and are not authoritative.

## Run locally

From the repository root:

    python3 -m http.server 5500

Open:

    http://localhost:5500/partner-ui/gcettb1/

See the active frontend README and canonical documentation for development
and testing details.

## Safety boundaries

- Do not apply SQL migrations by sorting filenames.
- The live Supabase migration ledger is authoritative.
- Migration 008 is applied and production-verified.
- Migration 009 is deferred and not approved for production.
- Never expose service-role keys or other server secrets in frontend code.

## Local configuration and contributor setup

The browser configuration file is generated locally and is intentionally excluded from Git.

### Requirements

- Node.js 20 or newer
- A Supabase project with the required schema, Storage bucket, and Edge Function configured

### Setup

1. Clone the repository.
2. Copy `.env.example` to `.env`.
3. Configure your own Supabase project URL and browser-safe publishable key.
4. Configure the media bucket, admin Edge Function name, MFA issuer, idle timeout, and upload limit.
5. Generate the browser configuration:

   `node scripts/generate-config.js`

6. Start a local static server from the repository root:

   `python -m http.server 5500`

7. Open `http://localhost:5500/partner-ui/gcettb1/`.

### Configuration security

- Never commit `.env` or generated `assets/js/config.js`.
- Never use a Supabase service-role or secret key in browser configuration.
- Use a separate Supabase project and browser-safe publishable key for contributor development.
- Configure the same required settings as Vercel environment variables for deployment.
- The Vercel build runs `node scripts/generate-config.js && node scripts/build-dist.js` and publishes `dist/` (an allow-list copy of `index.html`, `style.css` and `assets/` only, so `tests/`, `README.md` and `standalone-single-file.html` are never public). Security headers are set in `vercel.json`.
- The publishable key is public by design; enforce access through Supabase Row Level Security and server-side authorization.

### Configuration generator test

Run:

`node scripts/test-config-generator.js`
