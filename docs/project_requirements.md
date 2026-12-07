# Project Requirements

## 1. Project Overview

**Project:** GCETTB Centenary TechFest  
**Institution:** Government College of Engineering & Textile Technology, Berhampore  
**Centenary period:** 1927–2027  
**Application:** Public-facing centenary and tech-fest information portal with a protected Maintainer Console.

The application provides visitors with official event information and published media. Authorized staff manage content through an authenticated administrative interface backed by Supabase.

## 2. Objectives

- Present the institution's centenary and TechFest information through a responsive public website.
- Publish notices, events, gallery items, videos and festival settings.
- Allow authorized staff to manage published content without editing source files.
- Provide secure staff authentication, role-based administration and auditability.
- Store uploaded media in Supabase Storage rather than embedding files in database records.
- Preserve a maintainable, testable and release-verifiable codebase.

## 3. User Roles

### Public visitor
- View published notices and events.
- Browse gallery images and video content.
- View public festival information and site settings.
- No account is required for public content.

### Maintainer
- Sign in using an authorized account.
- Complete the required multi-factor authentication and password-change flow.
- Create, edit and delete permitted content.
- Upload and manage supported media through the Maintainer Console.
- Cannot access administrator-only user-management capabilities.

### Administrator
- Has the permitted maintainer capabilities.
- Can create, deactivate and reactivate maintainers.
- Can initiate password and MFA resets.
- Can review administrative activity where supported.

Authorization is enforced by Supabase policies and server-side checks. Hiding a UI control is not an authorization mechanism.

## 4. Functional Requirements

### Public website
- Display published content from the backend.
- Support notices, events, gallery, videos and festival/site settings.
- Provide usable layouts across desktop and mobile viewports.
- Handle empty, loading and error states without exposing private data.

### Content management
- Support create, read, update and delete workflows for notices, events, gallery items and videos, subject to role permissions.
- Persist content in Supabase.
- Validate user-provided text, URLs, categories and media metadata.
- Support paginated content loading where implemented.
- Detect concurrent updates rather than silently overwriting a newer version.

### Media management
- Upload supported files to the project's configured Supabase Storage bucket.
- Store media references in content records rather than inline Base64 file data.
- Validate media type, URL and upload-path constraints.
- Support thumbnails and media previews where implemented.
- Delete replaced or removed objects only after a confirmed successful content write and a live check that the object is no longer referenced.
- Fail closed when a write or reference check has an ambiguous result.

### Authentication and administration
- Authenticate staff through Supabase Auth.
- Require TOTP-based MFA and the required assurance level for protected operations.
- Require an active staff profile with an authorized role.
- Enforce temporary-password changes before normal protected use.
- Restrict user-management actions to administrators.
- Record supported content and administrative changes in the audit log.

## 5. Security Requirements

- Use Supabase Row Level Security (RLS) as the authoritative data-access boundary.
- Keep service-role and other privileged secrets out of browser code and distributable archives.
- Use only the publishable key in the public frontend.
- Validate and sanitize untrusted input before rendering.
- Escape dynamic text and validate navigable and media URLs.
- Restrict uploaded media to approved types, paths and size limits.
- Do not expose private profiles, audit records or administrative operations to anonymous users.
- Treat public Storage URLs as publicly readable by anyone who obtains the URL; confidential files must never be uploaded there.
- Preserve optimistic concurrency checks for mutations.
- Keep production database changes, deployments and configuration changes subject to explicit authorization and verification.

## 6. Non-Functional Requirements

### Usability and accessibility
- Responsive desktop and mobile presentation.
- Clear feedback for successful, rejected and failed actions.
- Predictable navigation and understandable administrative workflows.
- Appropriate loading and empty states.

### Performance
- Avoid loading unnecessary media and content.
- Use pagination for large collections where implemented.
- Prefer appropriately sized thumbnails and lazy-loaded media.
- Avoid unnecessary database writes.

### Reliability and maintainability
- Keep application responsibilities separated across API, storage, media and bridge modules.
- Maintain automated regression tests for critical behavior.
- Make release packaging fail when required files are missing or secret-like values are detected.
- Document implementation state separately from deployment and live-verification state.

## 7. Scope Boundaries

This document describes requirements for the current GCETTB Centenary TechFest portal. It does not authorize:
- Production schema changes or migrations.
- Production data deletion or bulk modification.
- Deployment or production configuration changes.
- Application of deferred migration 009.
- Uploading confidential or personal records to public media storage.

Such actions require the appropriate review and explicit approval.

## 8. Acceptance Criteria

- Public visitors can access published content without receiving staff privileges.
- Authorized staff can sign in and perform permitted content-management operations.
- Unauthorized or insufficiently authenticated requests are rejected by backend controls.
- Content mutations handle concurrency conflicts safely.
- Media validation and cleanup fail closed.
- Automated regression tests pass.
- The release archive contains required application and documentation files and excludes prohibited files and secret material.
- Deployment and live verification are recorded as separate states, with evidence.
