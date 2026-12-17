FROM postgres:17-alpine
ENV PGDATA=/var/lib/postgresql/data/pgdata \
    POSTGRES_PASSWORD_FILE=/var/lib/postgresql/data/admin_password \
    POSTGRES_INITDB_ARGS="--auth-host=scram-sha-256 --auth-local=trust"
COPY --chmod=755 entrypoint.sh /usr/local/bin/aster-db
COPY --chmod=755 healthcheck.sh /usr/local/bin/aster-db-ready
COPY --chmod=755 init.sh /docker-entrypoint-initdb.d/10-aster.sh
COPY --chmod=755 backup.sh /usr/local/bin/aster-db-backup
ENTRYPOINT ["/usr/local/bin/aster-db"]
CMD ["postgres"]
