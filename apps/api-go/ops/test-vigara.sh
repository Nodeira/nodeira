#!/usr/bin/env bash
# Offline rehearsal. Never bind a host tailnet address or read a deployment env.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
python3 -B ops/test_monitor.py
python3 -B ops/test-stack.py
unset NODEIRA_DATABASE_NAME
project="native-verify-$(openssl rand -hex 6)"
temp=$(mktemp -d)
export NODEIRA_DESKTOP_RELEASE=0.10.0 NODEIRA_ANDROID_RELEASE=314
export NODEIRA_IMAGE="nodeira-sync:$project"
export POSTGRES_PASSWORD="$(openssl rand -hex 32)" NODEIRA_APP_PASSWORD="$(openssl rand -hex 32)" NODEIRA_SYNC_TOKEN="$(openssl rand -hex 32)"
export NODEIRA_LISTEN_TLS=100.97.88.55:8443 NODEIRA_DB_PORT=${NODEIRA_TEST_DB_PORT:-37462} NODEIRA_LOCAL_PORT=${NODEIRA_TEST_LOCAL_PORT:-37461}
export NODEIRA_DOWNLOAD_TOKEN="$(openssl rand -hex 32)" NODEIRA_EXPORT_DIRECTORY="$temp/exports"
cat > "$temp/local.yaml" <<'YAML'
services:
  sync:
    environment:
      NODEIRA_LISTEN_TLS: ""
YAML
stack() {
    docker compose --env-file /dev/null -p "$project" -f compose.vigara.yaml -f "$temp/local.yaml" "$@"
}
cleanup() {
    stack down --volumes
    # Compose omits volumes no longer referenced after a certificate swap.
    for volume in $(docker volume ls -q --filter "label=com.docker.compose.project=$project"); do
        case "$volume" in
            "${project}_replacement"|"${project}_certificates") docker volume rm "$volume" ;;
        esac
    done
    if test -d "$temp/exports"; then
        docker run --rm --network none -v "$temp/exports:/test" --entrypoint chown postgres:17-alpine -R "$(id -u):$(id -g)" /test
    fi
    if [[ $NODEIRA_IMAGE == "nodeira-sync:$project" ]]; then
        docker image rm "$NODEIRA_IMAGE"
    fi
    rm -rf -- "$temp"
}
if [[ -n ${NODEIRA_TEST_IMAGE:-} ]]; then
    candidate=$(docker image inspect --format '{{.Id}}' "$NODEIRA_TEST_IMAGE")
    # Keep a verified registry digest intact through every Compose operation.
    if [[ $NODEIRA_TEST_IMAGE =~ @sha256:[0-9a-f]{64}$ ]]; then
        NODEIRA_IMAGE=$NODEIRA_TEST_IMAGE
    else
        docker image tag "$candidate" "$NODEIRA_IMAGE"
    fi
    echo "Rehearsing local image $candidate"
else
    docker build -q -t "$NODEIRA_IMAGE" .
fi
trap cleanup EXIT
trap 'echo "Rehearsal failed at line $LINENO (exit $?)" >&2' ERR
if ! stack up -d --wait --wait-timeout 130; then
    stack logs --tail=30 backup
    exit 1
fi
if [[ -n ${NODEIRA_TEST_IMAGE:-} ]]; then
    test "$(docker inspect -f '{{.Config.Image}}' "$(stack ps -q sync)")" = "$NODEIRA_IMAGE"
fi
python3 ops/monitor.py --local-only "$project"
curl -fsS -H @- -D "$temp/headers" -o /dev/null -d '{"server":"","after":0,"changes":[]}' \
    "http://127.0.0.1:$NODEIRA_LOCAL_PORT/v3/sync" <<< "Authorization: Bearer $NODEIRA_SYNC_TOKEN"
grep -qi '^nodeira-desktop-version: 0\.10\.0[[:space:]]*$' "$temp/headers"
grep -qi '^nodeira-android-code: 314[[:space:]]*$' "$temp/headers"
# Default monitoring must fail for this deliberately loopback-only rehearsal.
if python3 ops/monitor.py "$project" > "$temp/no-tls"; then exit 1; fi
grep -q 'TLS listener or identity check failed' "$temp/no-tls"
stack exec -T backup touch -t 200001010000 /tmp/verified
if python3 ops/monitor.py --local-only "$project" > "$temp/stale"; then exit 1; fi
grep -q 'older than 8 hours' "$temp/stale"
stack exec -T backup touch /tmp/verified
# A healthy marker alone must not hide a stale or missing download.
probe=$(docker inspect -f '{{index .Config.Healthcheck.Test 1}}' "$(stack ps -q backup)")
stack exec -T backup sh -ec "$probe"
stack exec -T backup touch -t 200001010000 /output/exports/nodeira.tar
if stack exec -T backup sh -ec "$probe"; then exit 1; fi
if python3 ops/monitor.py --local-only "$project" > "$temp/stale-archive"; then exit 1; fi
grep -q 'active archive missing, empty or older than 8 hours' "$temp/stale-archive"
stack exec -T backup mv /output/exports/nodeira.tar /output/exports/held.tar
if stack exec -T backup sh -ec "$probe"; then exit 1; fi
stack exec -T backup touch /output/exports/nodeira.tar
if stack exec -T backup sh -ec "$probe"; then exit 1; fi
stack exec -T backup mv /output/exports/held.tar /output/exports/nodeira.tar
stack exec -T backup touch /output/exports/nodeira.tar
stack exec -T backup sh -ec "$probe"
echo "Stale, missing and empty export detection passed"
download() {
    printf "Authorization: Bearer %s\n" "$1" | curl -sS -H @- -o "$2" -w '%{http_code}' "http://127.0.0.1:$NODEIRA_LOCAL_PORT/v3/backup"
}
test "$(download "$NODEIRA_SYNC_TOKEN" "$temp/denied")" = 401
test "$(download "$NODEIRA_DOWNLOAD_TOKEN" "$temp/first.tar")" = 200
if stack exec -T -e PGPASSWORD=wrong backup /bin/sh /backup.sh > "$temp/failed" 2>&1; then exit 1; fi
grep -q "password authentication failed" "$temp/failed"
test "$(download "$NODEIRA_DOWNLOAD_TOKEN" "$temp/again.tar")" = 200
cmp "$temp/first.tar" "$temp/again.tar"
curl -fsS "http://127.0.0.1:$NODEIRA_LOCAL_PORT/readyz"
stack run --rm --no-deps identity
devices() {
    stack exec -T -e NODEIRA_LISTEN_TLS="$NODEIRA_LISTEN_TLS" sync /nodeira-sync devices "$@"
}
devices qr Phone > "$temp/qr.png"
devices issue Laptop > "$temp/laptop.json"
devices list > "$temp/list"
id=$(python3 - "$temp" <<'PY'
import json,sys,pathlib
root=pathlib.Path(sys.argv[1])
assert (root/'qr.png').read_bytes().startswith(b'\x89PNG')
device=json.loads((root/'laptop.json').read_text())
assert device['url']=='https://100.97.88.55:8443' and device['ca'].startswith('-----BEGIN CERTIFICATE')
phone,laptop=map(json.loads,(root/'list').read_text().splitlines())
assert phone['status']=='invited' and laptop['status']=='active'
print(phone['id'])
PY
)
# Simulate the scheduled writer holding the publication lock. Queue a manual
# refresh and change the database while it waits. The restored dump below
# must contain the revocation, proving serialization starts before pg_dump.
stack exec -T backup sh -ec '
    exec 8</output/exports
    flock -n 8
    /bin/sh /backup.sh 8<&- >/tmp/refresh.log 2>&1 &
    refresh=$!
    for i in $(seq 1 100); do
        if test -f /tmp/release-export; then
            exec 8<&-
            wait "$refresh"
            exit 0
        fi
        sleep .2
    done
    exit 1
' > "$temp/second.log" 2>&1 &
writer=$!
for i in {1..40}; do
    if stack exec -T backup grep -q 'Waiting for the current export' /tmp/refresh.log 2>/dev/null; then break; fi
    sleep .1
done
stack exec -T backup grep -q 'Waiting for the current export' /tmp/refresh.log
test "$(download "$NODEIRA_DOWNLOAD_TOKEN" "$temp/queued.tar")" = 200
cmp "$temp/first.tar" "$temp/queued.tar"
devices revoke "$id"
devices list > "$temp/after-revocation"
grep -q '"status":"revoked"' "$temp/after-revocation"
stack exec -T backup touch -t 200001010000 /tmp/verified
stack exec -T backup touch /tmp/release-export
wait "$writer"
stack exec -T backup sh -ec "$probe"
test "$(download "$NODEIRA_DOWNLOAD_TOKEN" "$temp/second.tar")" = 200
python3 ops/unpack.py "$temp/second.tar" "$temp/verified"
stack exec -T db createdb -U postgres -O nodeira_app recovered
stack exec -T db pg_restore -U postgres -d recovered --role nodeira_app --no-owner --no-privileges --single-transaction < "$temp/verified/sync.dump"
test "$(stack exec -T db psql -U postgres -d recovered -XAt -c 'SELECT count(*) FROM nodeira_pilot.devices WHERE revoked_at IS NOT NULL')" = 1
echo "Overlapping export, uninterrupted download and post-lock revocation restore passed"
# Switch the app and backup source together, then roll back without writing new data.
stack stop sync
if python3 ops/monitor.py --local-only "$project" > "$temp/outage"; then exit 1; fi
grep -q 'sync: expected one running container' "$temp/outage"
original=$(stack exec -T db psql -U postgres -d nodeira -XAt -c 'SELECT server_id FROM nodeira_pilot.feed')
for source in recovered nodeira; do
    export NODEIRA_DATABASE_NAME="$source"
    stack up -d --wait --wait-timeout 130 sync backup
    test "$(stack exec -T backup printenv SOURCE_DB)" = "$source"
    archive="/output/exports/$source.tar"
    test "$(download "$NODEIRA_DOWNLOAD_TOKEN" "$temp/$source.tar")" = 200
    stack exec -T backup cat "$archive" | cmp - "$temp/$source.tar"
    python3 ops/unpack.py "$temp/$source.tar" "$temp/check-$source"
    # A download must never fall back to the other database's archive.
    stack exec -T backup mv "$archive" "$archive.held"
    test "$(download "$NODEIRA_DOWNLOAD_TOKEN" "$temp/unavailable")" = 503
    stack exec -T backup mv "$archive.held" "$archive"
    echo "Active $source archive download and fallback rejection passed"
    test "$(stack exec -T db psql -U postgres -d "$source" -XAt -c 'SELECT server_id FROM nodeira_pilot.feed')" = "$original"
    devices list > "$temp/after-switch"
    grep -q '"status":"revoked"' "$temp/after-switch"
    python3 ops/monitor.py --local-only "$project"
done
# Roll both certificate mounts to a fresh private volume. Preserve the old
# volume and database, revoke the previous active token, then test rollback.
laptop=$(python3 -c 'import json,sys;print(json.loads(sys.stdin.readlines()[1])["id"])' < "$temp/list")
devices revoke "$laptop"
stack stop sync
cat >> "$temp/local.yaml" <<'YAML'
    volumes:
      - replacement:/state:ro
  identity:
    volumes:
      - replacement:/state
volumes:
  replacement:
YAML
stack up -d --wait --wait-timeout 130 sync
devices issue Rotated > "$temp/rotated.json"
devices list > "$temp/rotated-list"
python3 - "$temp" <<'PY'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
before, after = (json.loads((root / name).read_text()) for name in ("laptop.json", "rotated.json"))
assert before["ca"] != after["ca"] and before["url"] == after["url"]
assert [json.loads(row)["status"] for row in (root / "rotated-list").read_text().splitlines()] == ["revoked", "revoked", "active"]
(root / "new-id").write_text(json.loads((root / "rotated-list").read_text().splitlines()[-1])["id"])
PY
test "$(stack exec -T db psql -U postgres -d nodeira -XAt -c 'SELECT server_id FROM nodeira_pilot.feed')" = "$original"
devices revoke "$(cat "$temp/new-id")"
stack stop sync
sed -i 's|replacement:/state|certificates:/state|g' "$temp/local.yaml"
stack up -d --wait --wait-timeout 130 sync
devices issue Rollback > "$temp/rollback.json"
python3 - "$temp" <<'PY'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
assert json.loads((root / "laptop.json").read_text())["ca"] == json.loads((root / "rollback.json").read_text())["ca"]
PY
if [[ ${NODEIRA_TEST_WEB:-} == 1 ]]; then
    node --test ops/test-merge.mjs ops/test-files.mjs ops/test-portable.mjs ops/test-plugins.mjs ops/test-block-model.mjs ops/test-direct.mjs
    (cd ../desktop-rs && cargo test --locked --offline -p nodeira-desktop \
        sync::download::tests::download_real_export -- --ignored --exact) | tee "$temp/desktop-download"
    grep -q "1 passed" "$temp/desktop-download"
    node ops/test-browser.cjs "$temp"
    node ops/test-plugins.cjs "$temp"
    node ops/test-editor.cjs
    node ops/test-recovery.cjs
    node ops/test-keyboard.cjs
    node ops/test-direct.cjs
    bash ops/test-native-browser.sh
    node ops/test-upgrade.cjs
    node ops/test-format.cjs
fi
echo "Independent stack, TLS identity rotation, rollback and device administration passed"
