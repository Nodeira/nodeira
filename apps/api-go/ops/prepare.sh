#!/usr/bin/env bash
# Compile for the local Linux Docker host. Never replace existing credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
bash ops/build-web.sh
umask 077
mkdir -p dist runtime/nodeira-pilot
CGO_ENABLED=0 GOOS=linux go build -mod=readonly -trimpath -ldflags="-s -w" -o dist/nodeira-sync .
if [[ ! -e .env ]]; then
    if [[ -e runtime/nodeira-pilot/client.env ]]; then
        echo 'Restore the original .env for this installation before upgrading.' >&2
        exit 1
    fi
    temp=$(mktemp runtime/env.XXXXXXXX)
    {
        printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)"
        printf 'NODEIRA_APP_PASSWORD=%s\n' "$(openssl rand -hex 32)"
        printf 'NODEIRA_SYNC_TOKEN=%s\n' "$(openssl rand -hex 32)"
        printf 'NODEIRA_UID=%s\nNODEIRA_GID=%s\n' "$(id -u)" "$(id -g)"
    } > "$temp"
    ln "$temp" .env
    unlink "$temp"
fi
grep '^NODEIRA_SYNC_TOKEN=' .env > runtime/nodeira-pilot/client.env
