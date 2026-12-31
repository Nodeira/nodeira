#!/usr/bin/env bash
# Neither the original PG data directory nor the credentials survive this drill.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
unset NODEIRA_DEVICE_FILE NODEIRA_LISTEN_TLS NODEIRA_DATABASE_URL NODEIRA_DB_CONTAINER
export NODEIRA_DB_NAME=nodeira NODEIRA_DB_USER=postgres NODEIRA_RESTORE_OWNER=nodeira_app
root=$(mktemp -d)
export NODEIRA_RECOVERY_TEST_ROOT="$root"
db= pid=
shutdown() {
    if [[ -n $pid ]]; then
        kill "$pid" 2>/dev/null || true
        wait "$pid" || true
        pid=
    fi
    if [[ -n $db ]]; then
        docker stop "$db" >/dev/null
        db=
    fi
}
cleanup() {
    shutdown
    rm -rf -- "$root"
}
trap cleanup EXIT
pg() { docker exec -i "$db" psql -XAtq -U postgres -v ON_ERROR_STOP=1 -d "$@"; }
cluster() {
    export POSTGRES_PASSWORD="$(openssl rand -hex 32)" NODEIRA_APP_PASSWORD="$(openssl rand -hex 32)"
    db=$(docker run -d --rm --tmpfs /var/lib/postgresql/data:rw,size=384m -p 127.0.0.1::5432 \
        -e POSTGRES_PASSWORD -e NODEIRA_APP_PASSWORD -e POSTGRES_USER=postgres -e POSTGRES_DB=nodeira postgres:17-alpine)
    export NODEIRA_DB_CONTAINER="$db"
    for _ in {1..40}; do
        if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -d nodeira >/dev/null; then break; fi
        sleep 1
    done
    docker exec -i "$db" sh < ops/init-db.sh
    port=$(docker port "$db" 5432/tcp | cut -d: -f2)
}
serve() {
    export NODEIRA_LOCAL_ADDR="127.0.0.1:$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
    export NODEIRA_SYNC_URL="http://$NODEIRA_LOCAL_ADDR" NODEIRA_SYNC_TOKEN="$(openssl rand -hex 32)"
    export NODEIRA_DATABASE_URL="postgres://nodeira_app:$NODEIRA_APP_PASSWORD@127.0.0.1:$port/$1?sslmode=disable"
    "$root/sync" > "$root/service.log" 2>&1 &
    pid=$!
    for _ in {1..40}; do
        if ! kill -0 "$pid"; then cat "$root/service.log"; exit 1; fi
        if curl -fs "$NODEIRA_SYNC_URL/readyz"; then return; fi
        sleep .25
    done
    cat "$root/service.log"
    exit 1
}
phase() {
    (cd ../desktop-rs && NODEIRA_RECOVERY_PHASE="$1" cargo test --offline --locked -p nodeira-desktop \
        sync::recovery::tests::disaster -- --ignored --exact) | tee "$root/result"
    grep -q '1 passed' "$root/result"
}
go build -mod=readonly -o "$root/sync" .
(cd ../desktop-rs && cargo build --offline --locked -p nodeira-desktop)
binary="${NODEIRA_TEST_BINARY:-$PWD/../desktop-rs/target/debug/nodeira-desktop}"
cluster
serve nodeira
phase seed
pg nodeira <<'SQL'
INSERT INTO nodeira_pilot.devices(label,digest,expires_at,revoked_at) VALUES
('paired',decode('01','hex'),NULL,NULL),('invite',decode('02','hex'),now()+interval '10 minutes',NULL),
('revoked',decode('03','hex'),NULL,now());
SQL
old=$(pg nodeira -c 'SELECT server_id FROM nodeira_pilot.feed')
archive=$(python3 ops/backup.py backup "$root/backups")
phase draft
if [[ ${NODEIRA_TEST_ANDROID:-} == 1 ]]; then
    curl -fsS -H "Authorization: Bearer $NODEIRA_SYNC_TOKEN" -H 'Content-Type: application/json' \
        -d '{"server":"","after":0,"changes":[]}' "$NODEIRA_SYNC_URL/v3/sync" > "$root/prior.json"
    (cd ../mobile && NODEIRA_PHONE_DRILL="$root" bash gradlew --offline --no-daemon --max-workers=1 \
        -Pkotlin.compiler.execution.strategy=in-process :notes:testDebugUnitTest --tests '*.RecoveryTest' --rerun)
    test -s "$root/phone.nodeira"
fi
shutdown
cluster
restore() { python3 ops/backup.py restore "$archive" --new-database recovered --promote-from "$1" --at-cursor "$2"; }
if restore 00000000-0000-0000-0000-000000000000 4 || restore "$old" 5; then exit 1; fi
new=$(restore "$old" 4)
test -n "$new"
test "$new" != "$old"
test "$(pg recovered -c 'SELECT count(*) FROM nodeira_pilot.devices WHERE revoked_at IS NOT NULL')" = 3
serve recovered
mkdir "$root/output"
recover() { "$binary" --recover-profile "$root/source" "$1" "$2" "$root/output"; }
if recover "$old" "$old" || recover "$new" "$old" || recover "$old" 00000000-0000-0000-0000-000000000000; then exit 1; fi
original=$(pg recovered -c 'SELECT id FROM nodeira_pilot.assets')
mv "$root/source/files/$original" "$root/original"
echo mismatch > "$root/source/files/$original"
if recover "$old" "$new"; then exit 1; fi
mv "$root/original" "$root/source/files/$original"
test -z "$(ls -A "$root/output")"
before=$(sha256sum "$root/source/workspace.sqlite3")
recovered=$(recover "$old" "$new")
test "$before" = "$(sha256sum "$root/source/workspace.sqlite3")"
test "$(pg recovered -c 'SELECT cursor FROM nodeira_pilot.feed')" = 4
test "$(pg recovered -c 'SELECT count(*) FROM nodeira_pilot.assets')" = 1
python3 - "$recovered" <<'PY'
import json, pathlib, sys
report = json.loads((pathlib.Path(sys.argv[1]) / "recovery-report.json").read_text())
assert report["oldCursor"] == 5 and report["newCursor"] == 4
assert len(report["localOnly"]) == len(report["review"]) == 3
comparisons = [json.loads((pathlib.Path(sys.argv[1]) / "review" / (key + ".json")).read_text())
               for key in report["review"]]
assert any(c["local"].get("entry", {}).get("editor", {}).get("title") == "Latest draft"
           and c["server"]["entry"]["editor"]["title"] == "Before" for c in comparisons)
PY
if [[ ${NODEIRA_TEST_ANDROID:-} == 1 ]]; then
    phone() { "$binary" --recover-profile "$1" "$old" "$new" "$root/output"; }
    head -c -1 "$root/phone.nodeira" > "$root/truncated"
    if phone "$root/truncated"; then exit 1; fi
    python3 - "$root" <<'PY'
import pathlib, sys
root = pathlib.Path(sys.argv[1])
data = (root / "phone.nodeira").read_bytes()
assert b"Phone draft" in data
(root / "changed").write_bytes(data.replace(b"Phone draft", b"Phone drAft"))
PY
    if phone "$root/changed"; then exit 1; fi
    cp "$root/phone.nodeira" "$root/corrupt"
    printf 'X' >> "$root/corrupt"
    if phone "$root/corrupt"; then exit 1; fi
    mobile=$(phone "$root/phone.nodeira")
    python3 - "$mobile" <<'PY'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
report = json.loads((root / "recovery-report.json").read_text())
assert report["oldCursor"] == 5 and report["newCursor"] == 4
assert len(report["localOnly"]) == 2
assert sorted(p.read_bytes() for p in (root / "files").iterdir()) == [b"# Original\r\n", b"Phone only\r\n"]
items = [json.loads(p.read_text()) for p in (root / "review").iterdir()]
assert any(c["local"].get("entry", {}).get("editor", {}).get("title") == "Phone draft"
           and c["server"]["entry"]["editor"]["title"] == "Before" for c in items)
PY
    test "$(pg recovered -c 'SELECT cursor FROM nodeira_pilot.feed')" = 4
    test "$(pg recovered -c 'SELECT count(*) FROM nodeira_pilot.assets')" = 1
    echo "Recovered Android draft, queued file and uncached original offline"
fi
export NODEIRA_RECOVERY_PATH="$recovered"
phase verify
if [[ ${NODEIRA_TEST_ANDROID:-} == 1 ]]; then
    NODEIRA_RECOVERY_PATH=$(phone "$root/phone.nodeira")
    phase phone
fi
echo "Recovered pending and post-backup edits and original attachments on a replacement cluster"
