#!/bin/bash
# Run from anywhere. Each desktop profile has its own isolated SQLite writer.
set -euo pipefail
cd "$(dirname "$0")"
config="${XDG_CONFIG_HOME:-$HOME/.config}/nodeira-pilot"
bin="$(realpath ../desktop-rs)/target"
umask 077
mkdir -p "$config" "$bin"
case ${1:-start} in
  start)
    bash ops/build-web.sh
    go build -o "$bin/nodeira-sync" .
    if [[ ! -f $config/server.env ]]; then
      password=$(openssl rand -hex 32)
      token=$(openssl rand -hex 32)
      printf 'POSTGRES_PASSWORD=%s\n' "$password" > "$config/db.env"
      printf 'NODEIRA_SYNC_TOKEN=%s\n' "$token" > "$config/client.env"
      cp "$config/client.env" "$config/server.env"
      printf 'NODEIRA_DATABASE_URL=postgres://postgres:%s@127.0.0.1:17452/nodeira?sslmode=disable\n' "$password" >> "$config/server.env"
    fi
    if docker container inspect nodeira-sync-db >/dev/null 2>&1; then
      docker start nodeira-sync-db
    else
      docker run -d --name nodeira-sync-db -p 127.0.0.1:17452:5432 \
        --env-file "$config/db.env" -e POSTGRES_DB=nodeira \
        -v nodeira-sync-data:/var/lib/postgresql/data postgres:17-alpine
    fi
    for i in {1..30}; do
      if docker exec nodeira-sync-db pg_isready -h 127.0.0.1 -U postgres -d nodeira >/dev/null; then break; fi
      sleep 1
    done
    systemctl --user is-active --quiet nodeira-sync || systemd-run --user --unit=nodeira-sync --collect \
      -p "EnvironmentFile=$config/server.env" -p "EnvironmentFile=-$config/remote.env" "$bin/nodeira-sync"
    ;;
  remote)
    export NODEIRA_DEVICE_FILE="$(realpath "${2:-$config/nodeira-device.json}")"
    export NODEIRA_PROFILE="${3:-${XDG_DATA_HOME:-$HOME/.local/share}/nodeira-remote}"
    exec "$bin/debug/nodeira-desktop"
    ;;
  desktop)
    export NODEIRA_SYNC_TOKEN="$(cut -d= -f2 < "$config/client.env")"
    export NODEIRA_PROFILE="${2:-${XDG_DATA_HOME:-$HOME/.local/share}/nodeira-synced}"
    exec "$bin/debug/nodeira-desktop"
    ;;
  stop)
    systemctl --user stop nodeira-sync
    docker stop nodeira-sync-db
    ;;
  *) echo "Usage: $0 start | desktop [profile] | remote [device.json] [profile] | stop" >&2; exit 1;;
esac
