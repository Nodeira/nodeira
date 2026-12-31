#!/usr/bin/env bash
# Run after assembling both minified variants. Pass an older production APK to
# check signing continuity when preparing an update.
set -euo pipefail
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
tools=${ANDROID_BUILD_TOOLS:-${sdk:?Set ANDROID_HOME}/build-tools/36.0.0}
dir="$(dirname "$0")/build/outputs/apk"
production="$dir/release/notes-release.apk"
pilot="$dir/pilot/notes-pilot.apk"
cert() {
    local digest
    digest=$("$tools/apksigner" verify --print-certs "$1" | sed -n 's/^Signer #1 certificate SHA-256 digest: //p')
    [[ $digest =~ ^[a-fA-F0-9]{64}$ ]] || { echo "No valid signing certificate for $1" >&2; return 1; }
    echo "$digest"
}
metadata() {
    local info id code
    info=$("$tools/aapt" dump badging "$1")
    id=$(sed -n "s/^package: name='\\([^']*\\)'.*/\\1/p" <<< "$info")
    code=$(sed -n "s/^package: .*versionCode='\\([0-9]*\\)'.*/\\1/p" <<< "$info")
    [[ "$id" == "$2" && $code =~ ^[0-9]+$ ]] || { echo "Unexpected package or version in $1" >&2; return 1; }
    if grep -q '^application-debuggable' <<< "$info"; then echo "Debuggable package $1" >&2; return 1; fi
    echo "$code"
}
id=com.deranjer.nodeira.notes
prod_code=$(metadata "$production" "$id.production")
pilot_code=$(metadata "$pilot" "$id")
prod_cert=$(cert "$production")
pilot_cert=$(cert "$pilot")
[[ "$prod_cert" != "$pilot_cert" && "$prod_code" == "$pilot_code" ]] || {
    echo "Expected distinct signing identities and matching version codes" >&2; exit 1;
}
if [[ $# -gt 0 ]]; then
    old_code=$(metadata "$1" "$id.production")
    old_cert=$(cert "$1")
    [[ "$prod_cert" == "$old_cert" && "$prod_code" -ge "$old_code" ]] || {
        echo "Production signing identity changed or version regressed" >&2; exit 1;
    }
    if [[ "$prod_code" == "$old_code" ]]; then
        echo "Same version code as the comparison build. Increment before publishing an update." >&2
    fi
fi
echo "Verified production and pilot signatures, package IDs and version code $prod_code"
