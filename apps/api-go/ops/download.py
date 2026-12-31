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


def download(origin, username, destination, password):
    url = urlsplit(origin)
    if (url.scheme != "https" or not url.hostname or url.path not in ("", "/")
            or url.username is not None or url.query or url.fragment):
        raise ValueError("Expected the HTTPS server URL")
    if destination.exists() or destination.is_symlink():
        raise ValueError("Choose an unused output filename")
    if not password:
        raise ValueError("Enter your administrator password")
    connection = http.client.HTTPSConnection(url.hostname, url.port, context=ssl.create_default_context(), timeout=90)
    headers = {"Content-Type": "application/json"}
    try:
        connection.request("POST", "/v3/auth/native", json.dumps({
            "device": "Desktop", "username": username, "password": password
        }), headers)
        login = connection.getresponse()
        if login.status != 200:
            raise ValueError("Account sign-in failed")
        headers["Authorization"] = "Bearer " + json.loads(login.read())["token"]
        connection.request("POST", "/v3/backup", json.dumps({"password": password}), headers)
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
        if "Authorization" in headers:
            try:
                connection.request("POST", "/v3/auth/logout", "{}", headers)
                if connection.getresponse().status != 204:
                    raise ValueError("Check the Desktop session in Account settings")
            except (OSError, http.client.HTTPException, ValueError):
                print("Could not sign out. Revoke this Desktop session in Account settings.", file=sys.stderr)
            finally:
                connection.close()


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="trusted HTTPS Nodeira server")
    parser.add_argument("username", help="administrator username")
    parser.add_argument("output", type=Path, help="new archive path on private storage")
    args = parser.parse_args()
    try:
        secret = getpass.getpass("Current password: ") if sys.stdin.isatty() else sys.stdin.readline().rstrip("\r\n")
        download(args.origin, args.username, args.output, secret)
        print("Verified", args.output)
    except (ValueError, KeyError, OSError, http.client.HTTPException, tarfile.TarError) as error:
        parser.error(str(error))
