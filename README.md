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
