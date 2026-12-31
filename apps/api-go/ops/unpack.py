#!/usr/bin/env python3
"""Validate a trusted Vigara snapshot or downloaded archive before restore."""
import argparse
import hashlib
import os
from pathlib import Path
import tarfile
import tempfile


def verify(source, root=None):
    digest = hashlib.sha256()
    with tarfile.open(source, mode="r|") as archive:
        for name in ("sha256", "sync.dump"):
            member = archive.next()
            if member is None or not member.isfile() or member.name != name or member.size <= 0:
                raise ValueError("Invalid Nodeira backup member")
            with archive.extractfile(member) as data:
                if name == "sha256":
                    if member.size != 65:
                        raise ValueError("Invalid checksum length")
                    checksum = data.read().decode("ascii").strip()
                elif root is None:
                    for chunk in iter(lambda: data.read(1024 * 1024), b""):
                        digest.update(chunk)
                else:
                    with (root / name).open("xb") as out:
                        for chunk in iter(lambda: data.read(1024 * 1024), b""):
                            digest.update(chunk)
                            out.write(chunk)
        if archive.next() is not None or digest.hexdigest() != checksum:
            raise ValueError("Unexpected backup member or checksum mismatch")
        if root is not None:
            (root / "sha256").write_text(checksum + "\n")


def unpack(source, destination):
    if destination.exists() or destination.is_symlink():
        raise ValueError("Choose an unused output directory")
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        root = Path(temp)
        verify(source, root)
        root.rename(destination)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    try:
        unpack(args.source, args.destination)
    except (ValueError, OSError, tarfile.TarError) as error:
        parser.error(str(error))
