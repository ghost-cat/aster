#!/bin/sh
set -eu
export PGPASSWORD="$(cat /run/aster-db/password)"
schema="$(psql -w -h 127.0.0.1 -U aster_app -d "$POSTGRES_DB" -XAtqc 'SELECT current_schema()')"
test "$schema" = "aster"
