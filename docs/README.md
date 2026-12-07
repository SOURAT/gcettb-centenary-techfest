# GCETTB Centenary TechFest — Documentation

This directory contains the six canonical project documents. These are the
current documentation references; historical snapshots are preserved in
`../backup/docs/` and should not be treated as current instructions.

| Document | Purpose |
|---|---|
| [Project Requirements](project_requirements.md) | Scope, roles, functional requirements and acceptance criteria |
| [System Architecture](architecture.md) | Frontend/backend boundaries, data access, authentication and migration safety |
| [Technology Stack](tech_stack.md) | Technologies, development environment and test tooling |
| [Implementation Plan](implementation_plan.md) | Project status, remaining phases and release gates |
| [Design System](design.md) | Visual language, design tokens, components and accessibility |
| [Project Memory and Handover](memory.md) | Current technical state, decisions, test evidence and next actions |

## Active application

The active application is `../partner-ui/gcettb1/`. Its frontend is backed by
Supabase. `standalone-single-file.html` in that directory is a legacy static
design demo, not the active Supabase-backed application.

## Important operating rules

- Do not execute every SQL file in filename order.
- Treat the live Supabase migration ledger as authoritative.
- Migration 008 is applied and production-verified.
- Migration 009 remains deferred and is not approved for production.
- Never put a Supabase service-role or secret key in browser code.
- A local test pass does not establish production deployment or verification.
