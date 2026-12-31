#!/usr/bin/env bash
# Push only to an ephemeral registry on this Docker host's loopback interface.
set -euo pipefail
umask 077
test "$#" = 1 || { echo "Usage: bash ops/test-registry.sh candidate-directory | --from-dist" >&2; exit 2; }
if [[ $1 == --from-dist ]]; then
    # Hosted CI builds the service without production keys or native packages.
    cd "$(dirname "$0")/.."
    test -x dist/nodeira-sync
    bundle=$(mktemp -d)
    tag="nodeira-sync:registry-test-$(openssl rand -hex 6)"
    trap 'docker image rm "$tag" >/dev/null 2>&1 || true; rm -rf -- "$bundle"' EXIT
    version=$(sed -n 's/^  version: //p' openapi.yaml)
    [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
    revision=$(git rev-parse HEAD)
    docker build --network=none --platform linux/amd64 -q -t "$tag" \
        --label "org.opencontainers.image.source=https://github.com/Nodeira/nodeira" \
        --label "org.opencontainers.image.version=$version" \
        --label "org.opencontainers.image.revision=$revision" .
    image=$(docker image inspect --format '{{.Id}}' "$tag")
    printf 'revision=%s\ndesktop_version=%s\nimage_id=%s\n' "$revision" "$version" "$image" >"$bundle/BUILD"
    docker image save "$tag" | gzip -n >"$bundle/nodeira-sync-$version.tar.gz"
    (cd "$bundle" && sha256sum BUILD *.tar.gz > SHA256SUMS)
    NODEIRA_TEST_IMAGE="$tag" bash ops/test-caddy.sh
    bash ops/test-registry.sh "$bundle"
    if [[ -n ${NODEIRA_CI_BUNDLE:-} ]]; then
        mkdir "$NODEIRA_CI_BUNDLE"
        cp "$bundle"/{BUILD,SHA256SUMS,*.tar.gz} "$NODEIRA_CI_BUNDLE/"
    fi
    exit
fi
bundle=$(realpath -e "$1")
cd "$(dirname "$0")/../../.."
verify() { python3 scripts/verify-native-image.py "$bundle" "$1"; }
(cd "$bundle" && sha256sum -c SHA256SUMS)
image=$(sed -n 's/^image_id=//p' "$bundle/BUILD")
version=$(sed -n 's/^desktop_version=//p' "$bundle/BUILD")
revision=$(sed -n 's/^revision=//p' "$bundle/BUILD")
[[ $image =~ ^sha256:[0-9a-f]{64}$ && $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $revision =~ ^[0-9a-f]{40}$ ]]
docker image inspect "$image" >/dev/null
tmp=$(mktemp -d)
cleanup() {
    if [[ -n ${repo:-} ]]; then
        for ref in "$repo:$version" "$repo:changed" "${reference:-}" "${changed:-}"; do
            if [[ -n $ref ]] && docker image inspect "$ref" >/dev/null 2>&1; then
                docker image rm "$ref" >/dev/null || true
            fi
        done
    fi
    if [[ -n ${registry:-} ]]; then docker stop "$registry" >/dev/null; fi
    rm -rf -- "$tmp"
}
trap cleanup EXIT
registry=$(docker run --rm -d -p 127.0.0.1::5000 --tmpfs /var/lib/registry:rw,size=128m \
    registry:3@sha256:b16f50434f3fc0f545c4b340b166b0d80f229c027859729bff1407396d006586)
addr=$(docker port "$registry" 5000/tcp)
[[ $addr =~ ^127\.0\.0\.1:[0-9]+$ ]]
repo="$addr/nodeira-test-$(openssl rand -hex 6)"
# Docker can accept and reset a connection before the registry is listening.
curl --noproxy '*' -fsS --retry-all-errors --retry 10 --retry-delay 1 --max-time 3 "http://$addr/v2/" -o /dev/null
publish() {
    docker push "$repo:$1" >"$tmp/push"
    local digest
    digest=$(sed -nE 's/^.*digest: (sha256:[0-9a-f]{64}) size:.*$/\1/p' "$tmp/push")
    [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || { cat "$tmp/push" >&2; return 1; }
    echo "$repo@$digest"
}
docker tag "$image" "$repo:$version"
reference=$(publish "$version")
docker image rm "$repo:$version" >/dev/null
verify "$reference"
if verify "$repo:$version" 2>"$tmp/tag"; then exit 1; fi
grep -q 'Supply registry/repository' "$tmp/tag"
# A different filesystem with matching labels must be refused.
mkdir "$tmp/context"
echo 'different payload' >"$tmp/context/marker"
printf 'FROM scratch\nCOPY marker /marker\n' >"$tmp/context/Dockerfile"
docker build --network=none --platform linux/amd64 -q -t "$repo:changed" \
    --label "org.opencontainers.image.version=$version" \
    --label "org.opencontainers.image.revision=$revision" "$tmp/context"
changed=$(publish changed)
if verify "$changed" 2>"$tmp/mismatch"; then exit 1; fi
grep -q 'differs from the candidate' "$tmp/mismatch" || { cat "$tmp/mismatch" >&2; exit 1; }
echo "Mutable tag and incorrect payload with matching labels rejected"
NODEIRA_TEST_IMAGE="$reference" bash apps/api-go/ops/test-vigara.sh
