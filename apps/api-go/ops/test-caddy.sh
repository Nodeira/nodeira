#!/usr/bin/env bash
# Rehearse the public Compose document behind a private, disposable Caddy.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
tmp=$(mktemp -d)
project="nodeira-caddy-$(openssl rand -hex 6)"
export NODEIRA_PUBLIC_HOST=notes.example.org NODEIRA_DATA_ROOT="$tmp/output" NODEIRA_CONTAINER_PREFIX="$project"
export NODEIRA_IMAGE="${NODEIRA_TEST_IMAGE:-nodeira-sync:$project}"
export POSTGRES_PASSWORD="$(openssl rand -hex 32)" NODEIRA_APP_PASSWORD="$(openssl rand -hex 32)"
export NODEIRA_SYNC_TOKEN="$(openssl rand -hex 32)"
unset NODEIRA_DATABASE_NAME NODEIRA_LOCAL_PORT NODEIRA_DB_PORT
stack() { docker compose --env-file /dev/null -p "$project" -f "$tmp/stack.json" "$@"; }
cleanup() {
    docker rm -f "$project" >/dev/null 2>&1 || true
    stack down --volumes
    if test -d "$tmp/output"; then
        docker run --rm --network none -v "$tmp/output:/test" --entrypoint chown postgres:17-alpine -R "$(id -u):$(id -g)" /test
    fi
    docker network rm "$project" >/dev/null
    if [[ -z ${NODEIRA_TEST_IMAGE:-} ]]; then docker image rm "$NODEIRA_IMAGE" >/dev/null; fi
    rm -rf -- "$tmp"
}
python3 ops/caddy-stack.py --data-root "$NODEIRA_DATA_ROOT" > "$tmp/stack.json"
python3 - "$tmp/stack.json" "$project" <<'PY'
import json, sys
path, network = sys.argv[1:]
stack = json.load(open(path))
assert stack["networks"]["web"] == {"external":True,"name":"web"}
assert stack["networks"]["default"]["internal"]
assert "configs" not in stack
stack["networks"]["web"]["name"] = network
assert set(stack["services"]) == {"db","sync"}
for name, service in stack["services"].items():
    assert "configs" not in service
    if name=="db":
        assert service["volumes"][0]["source"].startswith(path.rsplit("/", 1)[0] + "/output/")
    else:
        assert service["volumes"] == ["download-scratch:/tmp"]
    assert not service.get("ports") and service.get("network_mode") != "host"
    assert ("web" in service.get("networks", [])) == (name == "sync")
with open(path,"w") as output:
    json.dump(stack,output)
PY
export NODEIRA_SETUP_TOKEN="$(openssl rand -hex 32)"
stack config -q
if [[ -z ${NODEIRA_TEST_IMAGE:-} ]]; then docker build -q --network=none -t "$NODEIRA_IMAGE" .; fi
docker network create "$project" >/dev/null
trap cleanup EXIT
stack up -d --wait --wait-timeout 130
cid=$(stack ps -q sync)
test "$(docker inspect -f '{{index .Config.Labels "caddy"}}' "$cid")" = "$NODEIRA_PUBLIC_HOST"
test "$(docker inspect -f '{{index .Config.Labels "caddy.reverse_proxy"}}' "$cid")" = '{{upstreams 3001}}'
cat > "$tmp/Caddyfile" <<CADDY
$NODEIRA_PUBLIC_HOST {
    tls internal
    reverse_proxy sync:3001
}
CADDY
docker run -d --name "$project" --network "$project" -p 127.0.0.1::443 \
    -v "$tmp/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine >/dev/null
port=$(docker port "$project" 443/tcp |cut -d: -f2)
for i in {1..40}; do
    if docker cp "$project:/data/caddy/pki/authorities/local/root.crt" "$tmp/ca" 2>/dev/null; then break; fi
    sleep .25
done
url="https://$NODEIRA_PUBLIC_HOST"
request() {
    curl --noproxy '*' -sS --cacert "$tmp/ca" --connect-to "$NODEIRA_PUBLIC_HOST:443:127.0.0.1:$port" "$@"
}
request --retry-all-errors --retry 5 --retry-delay 1 -f "$url/" -o "$tmp/web"
grep -q Nodeira "$tmp/web"
stack exec -T sync /nodeira-sync devices issue Browser > "$tmp/device"
token=$(python3 - "$tmp/device" "$url" <<'PY'
import json, sys
d=json.load(open(sys.argv[1]))
assert d["url"]==sys.argv[2] and "ca" not in d
print(d["token"])
PY
)
exchange() {
    request -H @- -w '%{http_code}' -o "$tmp/sync" -d '{"server":"","after":0,"changes":[]}' "$url/v3/sync" <<<"Authorization: Bearer $1"
}
test "$(exchange "$NODEIRA_SYNC_TOKEN")" = 401
test "$(exchange "$token")" = 200
test "$(request -o /dev/null -w '%{http_code}' "$url/backups")" = 404
password=$(openssl rand -hex 24)
request -f "$url/v3/auth/options" | grep -q '"setup":true'
printf '{"username":"owner","password":"%s","setupToken":"%s"}' "$password" "$NODEIRA_SETUP_TOKEN" |
    request -f -H 'Content-Type: application/json' -H "Origin: $url" --data-binary @- "$url/v3/auth/setup" -o /dev/null
request -f "$url/v3/auth/options" | grep -q '"setup":false'
request -f -H 'Content-Type: application/json' -H "Origin: $url" -c "$tmp/cookies" --data-binary @- "$url/v3/auth/login" -o "$tmp/login" < <(printf '{"username":"owner","password":"%s"}' "$password")
handle=$(python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])' < "$tmp/login")
test "$(exchange "$handle")" = 401
request -f -b "$tmp/cookies" -H 'Content-Type: application/json' -H "Origin: $url" -H @- -d '{}' "$url/v3/auth/sessions" -o "$tmp/sessions" <<<"Authorization: Bearer $handle"
grep -q Browser "$tmp/sessions"
printf '{"password":"%s"}' "$password" > "$tmp/password.json"
request -f -b "$tmp/cookies" -H 'Content-Type: application/json' -H "Origin: $url" -H @- --data-binary @"$tmp/password.json" "$url/v3/backup" -o "$tmp/archive.tar" <<<"Authorization: Bearer $handle"
python3 ops/unpack.py "$tmp/archive.tar" "$tmp/archive"
echo "Caddy HTTPS, isolation, device authentication, and password-confirmed backup passed"
echo "Account login and browser session binding passed"
printf '{"username":"owner","password":"%s","device":"Desktop"}' "$password" | request -f -H 'Content-Type: application/json' --data-binary @- "$url/v3/auth/native" -o "$tmp/native"
session=$(python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])' < "$tmp/native")
test "$(exchange "$session")" = 200
request -f -H @- "$url/v3/export" -o "$tmp/account.zip" <<<"Authorization: Bearer $session"
python3 - "$tmp/account.zip" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    assert archive.testzip() is None and "manifest.json" in archive.namelist()
    assert any(name.endswith("/vault.json") for name in archive.namelist())
PY
test "$(request -H @- -o /dev/null -w '%{http_code}' "$url/v3/backup" <<<"Authorization: Bearer $session")" = 405
echo "Direct login and private account ZIP passed"

# Exercise the CLI against this stack only, preserving the test CA and DNS name.
SSL_CERT_FILE="$tmp/ca" python3 -B - "$tmp" "$url" "$port" <<'PY'
import json, pathlib, socket, sys
sys.path.insert(0,'ops')
from download import download
root, origin, port = pathlib.Path(sys.argv[1]), sys.argv[2], int(sys.argv[3])
lookup = socket.getaddrinfo
def loopback(host, requested, *args, **kwargs):
    assert host == 'notes.example.org' and requested == 443
    return lookup('127.0.0.1', port, *args, **kwargs)
socket.getaddrinfo = loopback
target = root/'cli.tar'
password = json.loads((root/'password.json').read_text())['password']
download(origin, 'owner', target, password)
try:
    download(origin, 'owner', target, password)
except ValueError as e:
    assert 'unused' in str(e)
else:
    raise AssertionError('replaced an existing backup')
PY
echo "Administrator CLI sign-in and verified download passed"
