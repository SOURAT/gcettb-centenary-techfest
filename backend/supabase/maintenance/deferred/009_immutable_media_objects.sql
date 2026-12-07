-- 009: make Storage objects immutable. DEPLOY ONLY AFTER the new frontend (media.js) is live and verified.
-- Why: with long-lived CDN caching (cache-control: max-age=31536000) an overwritten object would keep serving
-- stale bytes. New uploads always use a fresh UUID path (x-upsert: false), so nothing legitimate needs UPDATE.
-- To replace a file: upload a new path, update the row, delete the old object.
-- Safe to run while the old frontend is live ONLY if it never uses upsert/move (the repository's frontend does not),
-- but that is why this is a separate migration. Rollback: maintenance/009_rollback.sql. Idempotent.
begin;
drop policy if exists "staff update media" on storage.objects;
commit;
