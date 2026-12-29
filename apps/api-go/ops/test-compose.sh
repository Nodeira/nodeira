#!/usr/bin/env bash
# Run only against a disposable Compose project. The real .env is never read.
set -euo pipefail
cd "$(dirname "$0")/.."
temp=$(mktemp -d)
project="nodeira-test-$(openssl rand -hex 6)"
export NODEIRA_VERSION="$project"
export NODEIRA_LOCAL_PORT=${TEST_LOCAL_PORT:-37451} NODEIRA_DB_PORT=${TEST_DB_PORT:-37452}
export POSTGRES_PASSWORD="$(openssl rand -hex 32)" NODEIRA_APP_PASSWORD="$(openssl rand -hex 32)" NODEIRA_SYNC_TOKEN="$(openssl rand -hex 32)"
export NODEIRA_UID="$(id -u)" NODEIRA_GID="$(id -g)"
cat > "$temp/tmpfs.yaml" <<'YAML'
services:
  db:
    volumes:
      - type: tmpfs
        target: /var/lib/postgresql/data
        tmpfs:
          size: 402653184
YAML
stack() {
    docker compose --env-file /dev/null -p "$project" -f compose.yaml -f "$temp/tmpfs.yaml" "$@"
}
cleanup() {
    stack down --volumes --rmi local
    rm -rf -- "$temp"
}
trap cleanup EXIT
stack up --build --wait --wait-timeout 90
url="http://127.0.0.1:$NODEIRA_LOCAL_PORT"
curl --fail --silent "$url/readyz"
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$url/v3/sync")" = 401
exchange() {
    curl --fail --silent -K - -d '{"server":"","after":0,"changes":[]}' "$url/v3/sync" <<<"header = \"Authorization: Bearer $NODEIRA_SYNC_TOKEN\""
}
response=$(exchange)
python3 - "$temp" "$response" <<'PYTHON'
import json, pathlib, sys, uuid
root = pathlib.Path(sys.argv[1])
server = str(uuid.UUID(json.loads(sys.argv[2])["server"]))
vault = str(uuid.uuid4())
page = json.loads(pathlib.Path("../../packages/document-spec/fixtures/valid/checklist.json").read_text())
batch = {"server":server, "after":0, "changes":[
    {"id":vault, "rev":0, "data":{"vault":vault, "icon":"star", "name":"Recovery", "folders":[]}},
    {"id":page["id"], "rev":0, "data":{"vault":vault, "entry":{"editor":page}}}
]}
(root/"valid.json").write_text(json.dumps(batch))
page["blocks"] = []
(root/"invalid.json").write_text(json.dumps(batch))
PYTHON
submit() {
    curl -sS -o /dev/null -w '%{http_code}' -K - --data-binary "@$temp/$1.json" "$url/v3/sync" <<<"header = \"Authorization: Bearer $NODEIRA_SYNC_TOKEN\""
}
test "$(submit invalid)" = 400
test "$(exchange)" = "$response"
test "$(submit valid)" = 200
response=$(exchange)
python3 -c 'import json,sys; assert len(json.load(sys.stdin)["changes"]) == 2' <<< "$response"
export NODEIRA_DB_CONTAINER="$(stack ps -q db)"
export NODEIRA_RESTORE_OWNER=nodeira_app
archive=$(python3 ops/backup.py backup "$temp/backups")
python3 ops/backup.py restore "$archive" --new-database restored
stack stop sync
test "$(docker inspect -f '{{.State.ExitCode}}' "$(stack ps -aq sync)")" = 0
export NODEIRA_DATABASE_NAME=restored
stack up --wait --wait-timeout 60 sync
test "$(exchange)" = "$response"
db_sql() { stack exec -T db psql -XAt -U postgres -d restored -v ON_ERROR_STOP=1 "$@"; }
# Test cleanup on synthetic versions in the private, restored database.
db_sql <<'SQL'
INSERT INTO nodeira_pilot.versions(seq,id,vault,payload,created_at)
SELECT n,id,vault,payload,CASE WHEN n=3 THEN now() ELSE now()-interval '90 days' END
FROM nodeira_pilot.versions CROSS JOIN generate_series(3,62) n WHERE seq=2;
UPDATE nodeira_pilot.feed SET cursor=62;
SQL
db_sql < ops/prune.sql
test "$(db_sql -c 'SELECT count(*) FROM nodeira_pilot.versions')" = 62
db_sql -v apply_to=00000000-0000-0000-0000-000000000000 < ops/prune.sql
test "$(db_sql -c 'SELECT count(*) FROM nodeira_pilot.versions')" = 62
identity=$(db_sql -c 'SELECT server_id FROM nodeira_pilot.feed')
db_sql -v apply_to="$identity" < ops/prune.sql
test "$(db_sql -c 'SELECT count(*) FROM nodeira_pilot.versions')" = 53
test "$(db_sql -c 'SELECT count(*) FROM nodeira_pilot.versions WHERE seq IN (1,2,3,62)')" = 4
exchange | python3 -c 'import sys,json; assert [c["rev"] for c in json.load(sys.stdin)["changes"]]==[1,62]'
echo "Container smoke test passed"
