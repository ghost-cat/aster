#!/bin/sh
set -eu
umask 077
ASTER_BACKUP_DIR=$(mktemp -d)
export ASTER_BACKUP_DIR
trap 'rm -rf "$ASTER_BACKUP_DIR"' EXIT

# Keep the advisory lock in the psql session until both artifacts are complete.
psql -XqAt --username=postgres --dbname=aster -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
SELECT pg_advisory_lock(1723356260);
\! pg_dump -U postgres -d aster -Fc --no-owner --no-privileges --schema=aster -f "$ASTER_BACKUP_DIR/database.dump" && pg_restore -l "$ASTER_BACKUP_DIR/database.dump" >/dev/null && tar --exclude='./.site-*' -C /var/lib/aster/sources -cf "$ASTER_BACKUP_DIR/sources.tar" . && touch "$ASTER_BACKUP_DIR/complete"
SQL
test -f "$ASTER_BACKUP_DIR/complete"
tar -C "$ASTER_BACKUP_DIR" -cf - database.dump sources.tar
