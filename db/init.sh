#!/bin/sh
set -eu
export ASTER_PG_SECRET="$(cat /run/aster-db/password)"
psql -X --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -v ON_ERROR_STOP=1 -v db_name="$POSTGRES_DB" <<'SQL'
\getenv app_pw ASTER_PG_SECRET
CREATE ROLE aster_app LOGIN PASSWORD :'app_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT, CREATE ON DATABASE :"db_name" TO aster_app;
CREATE SCHEMA aster AUTHORIZATION aster_app;
ALTER ROLE aster_app SET search_path = aster;
SQL
unset ASTER_PG_SECRET
