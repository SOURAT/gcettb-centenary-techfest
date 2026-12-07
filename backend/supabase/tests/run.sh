#!/usr/bin/env bash
# Usage: backend/supabase/tests/run.sh   (needs a local PostgreSQL 14+ and permission to run as `postgres`)
# Replays the migrations in the order they were applied to the LIVE project, then runs the 008/009 tests.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; MIG="$HERE/../migrations"; MAINT="$HERE/../maintenance"
DB="tf_test_$$"
P() { sudo -u postgres -- bash -c "psql -h /var/run/postgresql -p 5433 -X -q -v ON_ERROR_STOP=1 -d $1 -f $2" ; }
sudo -u postgres -- bash -c "createdb -h /var/run/postgresql -p 5433 $DB"; trap 'sudo -u postgres -- bash -c "dropdb -h /var/run/postgresql -p 5433 --if-exists $DB"' EXIT
P $DB "$HERE/stub_supabase.sql"
# live ledger order: 001, 002_access_control, 002_rls_and_grants, 003, 004 (maintenance), 005, 006_site_photos, 007
# 011 is a no-op on the live DB (004 already ran); it is replayed last so the fresh-project path is covered too.
for f in 001_core_schema 002_access_control 002_rls_and_grants 003_storage_media; do P $DB "$MIG/$f.sql"; done
P $DB "$MAINT/004_remove_duplicate_objects.sql"
for f in 005_media_word_mime_types 006_site_photos 007_media_pagination_and_paths 011_drop_legacy_duplicate_objects; do P $DB "$MIG/$f.sql"; done
# Tests use \i with absolute paths so they can apply / roll back the migrations themselves.
sudo -u postgres -- bash -c "psql -h /var/run/postgresql -p 5433 -X -q -v ON_ERROR_STOP=1 -v mig=$MIG -v maint=$MAINT -d $DB -f $HERE/008.test.sql"
