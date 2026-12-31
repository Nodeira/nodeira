#!/usr/bin/env bash
# Use a dedicated private directory outside the checkout. Never overwrite a key.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
keys="${NODEIRA_SIGNING_DIR:-$HOME/.config/nodeira-signing}"
export NODEIRA_KEYSTORE_FILE="$keys/notes.p12"
case "${1:-}" in
  init)
    mkdir -p "$(dirname "$keys")"
    mkdir -m 700 "$keys"
    openssl rand -hex 32 > "$keys/password"
    keytool -genkeypair -storetype PKCS12 -keystore "$NODEIRA_KEYSTORE_FILE" \
        -storepass:file "$keys/password" -alias nodeira-notes -keyalg RSA -keysize 4096 \
        -validity 12000 -dname 'CN=Nodeira Notes'
    echo "Keep an encrypted backup of $keys for future upgrades."
    ;;
  build)
    test -f "$NODEIRA_KEYSTORE_FILE" && test -s "$keys/password" || {
        echo 'Restore the existing signing material or initialize a new installation.' >&2
        exit 1
    }
    export NODEIRA_KEYSTORE_PASSWORD="$(cat "$keys/password")"
    shift
    bash gradlew --no-daemon :notes:assembleRelease "$@"
    ;;
  *) echo 'Usage: notes/signing.sh init | build [Gradle options]' >&2; exit 2;;
esac
