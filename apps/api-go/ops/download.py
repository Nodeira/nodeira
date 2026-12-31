#!/usr/bin/env python3
"""Download and verify a Nodeira server export over HTTPS."""
import argparse
import getpass
import http.client
import json
import os
from pathlib import Path
import shutil
import ssl
import sys
import tarfile
import tempfile
from urllib.parse import urlsplit

from unpack import verify


def download(device, destination, token):
    profile = json.loads(device.read_text())
    url = urlsplit(profile["url"])
    if (url.scheme != "https" or not url.hostname or url.path not in ("", "/")
            or url.username is not None or url.query or url.fragment):
        raise ValueError("Expected the HTTPS server URL")
    if destination.exists() or destination.is_symlink():
        raise ValueError("Choose an unused output filename")
    if not 32 <= len(token) <= 256 or token == profile.get("token"):
        raise ValueError("Enter the separate backup download token")
    if "ca" in profile:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_verify_locations(cadata=profile["ca"])
    else:
        context = ssl.create_default_context()
    connection = http.client.HTTPSConnection(url.hostname, url.port, context=context, timeout=90)
    try:
        connection.request("GET", "/v3/backup", headers={"Authorization": "Bearer " + token})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError(f"Backup download failed (HTTP {response.status})")
        length = int(response.getheader("Content-Length", "-1"))
        with tempfile.NamedTemporaryFile(dir=destination.parent) as output:
            shutil.copyfileobj(response, output, length=1024 * 1024)
            if output.tell() != length:
                raise ValueError("Incomplete backup download")
            output.flush()
            os.fsync(output.fileno())
            verify(output.name)
            os.link(output.name, destination)
    finally:
        connection.close()


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("device", type=Path, help="trusted desktop device JSON with optional private CA")
    parser.add_argument("output", type=Path, help="new archive path on private storage")
    args = parser.parse_args()
    try:
        secret = getpass.getpass("Backup download token: ") if sys.stdin.isatty() else sys.stdin.readline().strip()
        download(args.device, args.output, secret)
        print("Verified", args.output)
    except (ValueError, KeyError, OSError, http.client.HTTPException, tarfile.TarError) as error:
        parser.error(str(error))
