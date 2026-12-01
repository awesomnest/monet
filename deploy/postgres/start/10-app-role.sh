#!/bin/bash
# Runs on every PostgreSQL start (idempotent). Creates the limited `app` role that the API
# uses at runtime. The `migrator` role (created by the image) owns the schema and runs
# migrations. Tables that migrator creates later are readable and writable by `app` through
# default privileges. Migrations REVOKE UPDATE and DELETE on audit_logs (append-only).
set -eu

psql -v ON_ERROR_STOP=1 -d "${POSTGRESQL_DATABASE}" -v app_password="${APP_DB_PASSWORD}" <<'SQL'
SELECT format('CREATE ROLE app LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app')
\gexec
SELECT format('ALTER ROLE app WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE', :'app_password')
\gexec

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app;
GRANT CONNECT ON DATABASE :"DBNAME" TO app;

ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app;
SQL
