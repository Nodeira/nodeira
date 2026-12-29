#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/^version = "\(.*\)"$/\1/p' crates/desktop/Cargo.toml)
arch=$(dpkg --print-architecture)
out="$PWD/target/deliverables"
mkdir -p "$out"
cargo build --release --locked -p nodeira-desktop "$@"
tmp=$(mktemp -d "$PWD/target/package.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/DEBIAN"
install -Dm755 -s target/release/nodeira-desktop "$tmp/usr/lib/nodeira-notes/nodeira-desktop"
install -Dm755 packaging/nodeira-notes "$tmp/usr/bin/nodeira-notes"
install -Dm644 packaging/nodeira-native.desktop "$tmp/usr/share/applications/nodeira-native.desktop"
install -Dm644 ../docs/static/img/logo.svg "$tmp/usr/share/icons/hicolor/scalable/apps/nodeira-native.svg"
install -Dm644 ../../LICENSE "$tmp/usr/share/doc/nodeira-notes/copyright"
install -Dm644 README.md "$tmp/usr/share/doc/nodeira-notes/README.md"
glibc=$(objdump -T target/release/nodeira-desktop | awk '/GLIBC_[0-9]/{print $0}' | grep -oE 'GLIBC_[0-9.]+' | sort -Vu | tail -1)
cat > "$tmp/DEBIAN/control" <<CONTROL
Package: nodeira-notes
Version: $version
Architecture: $arch
Maintainer: Nodeira contributors <noreply@users.noreply.github.com>
Section: editors
Priority: optional
Depends: libc6 (>= ${glibc#GLIBC_}), libgcc-s1, libgl1, libegl1, libx11-6, libxkbcommon0, libxkbcommon-x11-0, libwayland-client0, libxcursor1, libxrandr2, libxi6
Recommends: poppler-utils, xdg-desktop-portal
Description: Native Nodeira block editor with personal vault sync
CONTROL
# A private staging umask must not restrict the installed package directories.
find "$tmp" -type d -exec chmod 0755 {} +
chmod 0644 "$tmp/DEBIAN/control"
file="nodeira-notes_${version}_${arch}.deb"
dpkg-deb --root-owner-group -Zxz -z4 --build "$tmp" "$out/$file"
(cd "$out" && sha256sum "$file" > "$file.sha256")
