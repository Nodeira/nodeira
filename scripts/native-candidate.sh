#!/usr/bin/env bash
# Build a private Linux/Android/server candidate. Never push, deploy or create a signing key.
set -euo pipefail
umask 077
if [[ $# != 1 ]]; then
    echo "Usage: bash scripts/native-candidate.sh path/to/previous-signed-production.apk" >&2
    exit 2
fi
previous=$(realpath -e "$1")
cd "$(dirname "$0")/.."
android=apps/mobile/notes
desktop=apps/desktop-rs
api=apps/api-go
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
tools=${ANDROID_BUILD_TOOLS:-${sdk:?Set ANDROID_HOME}/build-tools/36.0.0}
revision=$(git rev-parse HEAD)
current() {
    [[ $(git rev-parse HEAD) == "$revision" && -z $(git status --porcelain --untracked-files=normal) ]] || {
        echo 'Build the candidate from a clean, unchanged checkout.' >&2
        exit 1
    }
}
current
version=$(sed -n 's/^  version: //p' "$api/openapi.yaml")
code=$(sed -n 's/^ *versionCode = //p' "$android/build.gradle.kts")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $code =~ ^[1-9][0-9]*$ ]]
[[ $(dpkg --print-architecture) == amd64 ]] || { echo 'Use the Linux amd64 builder.' >&2; exit 1; }
root="$PWD/$desktop/target/deliverables"
name="nodeira-$version-${revision:0:12}"
output="$root/$name"
image="nodeira-sync:$version-${revision:0:12}"
[[ ! -e "$output" && ! -L "$output" ]] || { echo "Candidate exists: $output" >&2; exit 1; }
if docker image inspect "$image" >/dev/null 2>&1; then
    echo "Image tag already exists: $image" >&2
    exit 1
fi
apk="$android/build/outputs/apk/release/notes-release.apk"
if [[ "$previous" -ef "$apk" ]]; then
    echo 'Preserve the previous APK outside the Gradle output directory first.' >&2
    exit 1
fi
mkdir -p "$root"
stage=$(mktemp -d "$root/.candidate.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
offline=()
if [[ ${NODEIRA_BUILD_OFFLINE:-} == 1 ]]; then
    offline=(--offline)
    export GOPROXY=off
fi
export SOURCE_DATE_EPOCH
SOURCE_DATE_EPOCH=$(git log -1 --format=%ct)
bash "$desktop/packaging/linux.sh" "${offline[@]}"
deb="nodeira-notes_${version}_amd64.deb"
grep -Fxq "version = \"$version\"" "$desktop/crates/desktop/Cargo.toml"
[[ $(dpkg-deb -f "$root/$deb" Version) == "$version" ]]
(cd "$root" && sha256sum -c "$deb.sha256")
cp "$root/$deb" "$stage/"
bash "$android/signing.sh" build "${offline[@]}" --max-workers=2 \
    -Pkotlin.incremental=false -Pkotlin.compiler.execution.strategy=in-process :notes:assemblePilot
bash "$android/verify-apks.sh" "$previous"
metadata() {
    "$tools/aapt" dump badging "$1" | sed -n "s/^package: .*versionCode='\\([0-9]*\\)' versionName='\\([^']*\\)'.*/\\1 \\2/p"
}
read -r old_code _ <<< "$(metadata "$previous")"
[[ $(metadata "$apk") == "$code $version" && "$code" -gt "$old_code" ]] || {
    echo 'Expected matching package versions and a strictly newer Android build.' >&2
    exit 1
}
cp "$apk" "$stage/nodeira-notes-$version-$code.apk"
mkdir -p "$api/dist"
(cd "$api" && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -mod=readonly -trimpath -buildvcs=false -ldflags='-s -w' -o dist/nodeira-sync .)
current
docker build --network=none --platform linux/amd64 --label "org.opencontainers.image.revision=$revision" \
    --label "org.opencontainers.image.version=$version" -t "$image" "$api"
id=$(docker image inspect -f '{{.Id}}' "$image")
docker image save "$image" | gzip -n >"$stage/nodeira-sync-$version.tar.gz"
cat >"$stage/BUILD" <<BUILD
revision=$revision
desktop_version=$version
android_version_code=$code
local_image=$image
image_id=$id
BUILD
(cd "$stage" && sha256sum BUILD *.deb *.apk *.tar.gz > SHA256SUMS && sha256sum -c SHA256SUMS)
mv -T "$stage" "$output"
echo "Private candidate: $output"
