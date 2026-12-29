#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${NODEIRA_DB_CONTAINER:?Set an isolated test PostgreSQL container}"
export NODEIRA_DB_NAME="test_$(openssl rand -hex 8)"
target="restored_$(openssl rand -hex 8)"
root=$(mktemp -d)
pg() { docker exec -i "$NODEIRA_DB_CONTAINER" "$1" -U postgres "${@:2}"; }
pg createdb "$NODEIRA_DB_NAME"
cleanup() {
    pg dropdb "$NODEIRA_DB_NAME"
    rm -rf -- "$root"
}
trap cleanup EXIT
pg psql -Xq -v ON_ERROR_STOP=1 "$NODEIRA_DB_NAME" < ../schema.sql
pg psql -Xq -v ON_ERROR_STOP=1 "$NODEIRA_DB_NAME" <<'SQL'
INSERT INTO nodeira_pilot.feed(cursor) VALUES(3);
INSERT INTO nodeira_pilot.assets VALUES ('22222222-2222-2222-2222-222222222222',decode('00ff00','hex'));
INSERT INTO nodeira_pilot.versions(seq,id,vault,payload)
SELECT n, id::uuid, '11111111-1111-1111-1111-111111111111', convert_to(body,'UTF8')
FROM (VALUES
(1,'11111111-1111-1111-1111-111111111111','{"name":"first"}'),
(2,'11111111-1111-1111-1111-111111111111','{"name":"renamed"}'),
(3,'22222222-2222-2222-2222-222222222222','{"entry":{"file":{}}}')) t(n,id,body);
SQL
backup() { python3 backup.py "$@"; }
first=$(backup backup "$root" --keep 1)
second=$(backup backup "$root" --keep 1)
test ! -e "$first"
backup verify "$second"
if backup restore "$second" --new-database "$NODEIRA_DB_NAME"; then exit 1; fi
backup restore "$second" --new-database "$target"
snapshot() {
    pg psql -XAt -v ON_ERROR_STOP=1 "$1" -c 'TABLE nodeira_pilot.feed; SELECT * FROM nodeira_pilot.versions ORDER BY seq; TABLE nodeira_pilot.assets;'
}
before=$(snapshot "$NODEIRA_DB_NAME")
after=$(snapshot "$target")
pg dropdb "$target"
test "$before" = "$after"
echo corrupt >> "$second/sync.dump"
if backup verify "$second"; then exit 1; fi
pg psql -Xq "$NODEIRA_DB_NAME" -c 'DELETE FROM nodeira_pilot.assets'
if backup backup "$root" --keep 1; then exit 1; fi
test -d "$second"
echo "Recovery checks passed"
