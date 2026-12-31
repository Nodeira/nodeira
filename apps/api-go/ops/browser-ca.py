#!/usr/bin/env python3
"""Extract a browser CA after checking its fingerprint against Nodeira tls-check."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import ssl


def extract(device, expected, output):
    if device.stat().st_size > 32768:
        raise ValueError("Oversized device file")
    pem = json.loads(device.read_text())["ca"]
    if not isinstance(pem, str) or pem.count("-----BEGIN CERTIFICATE-----") != 1:
        raise ValueError("Expected one private root certificate")
    der = ssl.PEM_cert_to_DER_cert(pem)
    if hashlib.sha256(der).hexdigest() != expected.lower():
        raise ValueError("CA fingerprint differs from the listener")
    # Export only the verified certificate, never the device token or other data.
    with output.open("x", encoding="ascii") as stream:
        stream.write(ssl.DER_cert_to_PEM_cert(der))


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("device", type=Path, help="private browser device JSON")
    parser.add_argument("ca_sha256", help="fingerprint from the server's tls-check command")
    parser.add_argument("output", type=Path, help="unused PEM file path")
    args = parser.parse_args()
    try:
        extract(args.device, args.ca_sha256, args.output)
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.error(str(error))
