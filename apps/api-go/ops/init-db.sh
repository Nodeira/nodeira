#!/bin/sh
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv app_password NODEIRA_APP_PASSWORD
CREATE ROLE nodeira_app LOGIN PASSWORD :'app_password';
GRANT CREATE ON DATABASE nodeira TO nodeira_app;
SQL
