"""Check an immutable registry pull against a trusted Nodeira service archive."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile

DIGEST = r"sha256:[0-9a-f]{64}"
REFERENCE = rf"[a-z0-9][a-z0-9.-]*(?::[0-9]+)?/[a-z0-9][a-z0-9._/-]*@{DIGEST}"


def check_file(path, checksums):
    with path.open("rb") as stream:
        digest = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if f"{digest.hexdigest()}  {path.name}" not in checksums:
        raise ValueError(f"Checksum mismatch for {path.name}")


def config_digest(path, revision, version):
    # Compare the configuration blob, including the uncompressed layer digests.
    # An OCI index containing attestations can have a different registry digest.
    with tarfile.open(path) as archive:
        def read(name):
            member = archive.getmember(name)
            if not member.isfile() or member.size > 1024 * 1024:
                raise ValueError("Invalid image metadata")
            return archive.extractfile(member).read()

        manifest, = json.loads(read("manifest.json"))
        raw = read(manifest["Config"])
        config = json.loads(raw)
        labels = config["config"]["Labels"]
        if (config["os"] != "linux" or config["architecture"] != "amd64"
                or labels["org.opencontainers.image.revision"] != revision
                or labels["org.opencontainers.image.version"] != version
                or not config["rootfs"]["diff_ids"]):
            raise ValueError("Unexpected platform, release version, revision or empty image")
        return hashlib.sha256(raw).hexdigest()


def verify(directory, reference):
    if not re.fullmatch(REFERENCE, reference):
        raise ValueError("Supply registry/repository@sha256:<64 lowercase hex digits>")
    checksums = (directory / "SHA256SUMS").read_text().splitlines()
    build = directory / "BUILD"
    check_file(build, checksums)
    fields = dict(line.split("=", 1) for line in build.read_text().splitlines())
    version, revision = fields["desktop_version"], fields["revision"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version) or not re.fullmatch("[a-f0-9]{40}", revision):
        raise ValueError("Invalid BUILD metadata")
    image = directory / f"nodeira-sync-{version}.tar.gz"
    check_file(image, checksums)
    expected = config_digest(image, revision, version)
    subprocess.run(["docker", "pull", "--platform", "linux/amd64", reference], check=True)
    with tempfile.TemporaryDirectory() as temp:
        actual = Path(temp) / "registry.tar"
        subprocess.run(["docker", "image", "save", "--platform", "linux/amd64",
                        "-o", actual, reference], check=True)
        if config_digest(actual, revision, version) != expected:
            raise ValueError("Pulled image configuration or filesystem differs from the candidate")
    print(f"Verified Linux amd64 {version} at {revision}")
    print(f"NODEIRA_IMAGE={reference}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("reference")
    args = parser.parse_args()
    try:
        verify(args.candidate, args.reference)
    except (OSError, KeyError, TypeError, ValueError, tarfile.TarError, subprocess.CalledProcessError) as error:
        raise SystemExit(f"Image verification failed: {error}")
