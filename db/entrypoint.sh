#!/bin/sh
set -eu
umask 077
mkdir -p /run/aster-db /var/lib/postgresql/data
chown postgres:postgres /var/lib/postgresql/data
chmod 700 /var/lib/postgresql/data
chmod 755 /run/aster-db

# Never silently change the app password on an existing cluster.
if [ -s "$PGDATA/PG_VERSION" ] && [ ! -s /run/aster-db/password ]; then
  echo 'Missing the PostgreSQL application password volume. Reattach the original pair of volumes.' >&2
  exit 1
fi
if [ ! -s "$POSTGRES_PASSWORD_FILE" ]; then
  head -c 36 /dev/urandom | base64 > "$POSTGRES_PASSWORD_FILE"
fi
chown postgres:postgres "$POSTGRES_PASSWORD_FILE"
chmod 400 "$POSTGRES_PASSWORD_FILE"
if [ ! -s /run/aster-db/password ]; then
  head -c 36 /dev/urandom | base64 > /run/aster-db/password
fi
# Only this volume is mounted read-only in the unprivileged application container.
chmod 444 /run/aster-db/password
exec /usr/local/bin/docker-entrypoint.sh "$@"
