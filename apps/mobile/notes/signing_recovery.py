"""Offline Linux recovery of Nodeira's Android signing identity."""
import argparse
from contextlib import ExitStack
import getpass
import hashlib
import io
import os
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
import warnings
import zipfile

FILES = ("notes.p12", "password")
LIMIT = 1024 * 1024


def crypt(home, data, phrase, decrypt=False):
    # Read the passphrase from a pipe, never from argv, environment or disk.
    command = ["gpg", "--no-options", "--homedir", str(home),
               "--batch", "--no-symkey-cache", "--pinentry-mode", "loopback",
               "--passphrase-fd", "0", "--status-fd", "2", "--output", "-"]
    if decrypt:
        command += ["--decrypt", "--max-output", str(LIMIT)]
    else:
        command += ["--symmetric", "--cipher-algo", "AES256", "--compress-algo", "none"]
    result = subprocess.run(command, input=phrase + b"\n" + data, capture_output=True)
    if result.returncode or not result.stdout or (
        decrypt and b"[GNUPG:] DECRYPTION_OKAY" not in result.stderr.splitlines()
    ):
        raise ValueError("GnuPG failed. Check the passphrase and archive integrity.")
    return result.stdout


def pack(keys):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name in FILES:
            source = keys / name
            if source.is_symlink() or not source.is_file() or not 0 < source.stat().st_size < LIMIT:
                raise ValueError("Missing or invalid signing file: " + name)
            archive.writestr(name, source.read_bytes())
    return buffer.getvalue()


def unpack(payload, directory):
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        if tuple(archive.namelist()) != FILES:
            raise ValueError("Unexpected signing archive contents.")
        for name in FILES:
            info = archive.getinfo(name)
            if info.compress_type != zipfile.ZIP_STORED or not 0 < info.file_size < LIMIT:
                raise ValueError("Invalid signing archive member.")
            with (directory / name).open("xb") as output:
                output.write(archive.read(name))


def verify(keys, apk):
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if not sdk and not os.environ.get("ANDROID_BUILD_TOOLS"):
        raise ValueError("Set ANDROID_HOME or ANDROID_BUILD_TOOLS.")
    tools = Path(os.environ.get("ANDROID_BUILD_TOOLS") or Path(sdk) / "build-tools/36.0.0")
    metadata = subprocess.check_output([tools / "aapt", "dump", "badging", apk])
    if not metadata.startswith(b"package: name='com.deranjer.nodeira.notes.production' ") or b"application-debuggable" in metadata:
        raise ValueError("Expected a trusted production Notes APK.")
    signer = subprocess.check_output([tools / "apksigner", "verify", "--print-certs", apk])
    digests = re.findall(rb"^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]+)$", signer, re.M)
    args = ["-alias", "nodeira-notes", "-keystore", keys / "notes.p12",
            "-storetype", "PKCS12", "-storepass:file", keys / "password", "-keypass:file", keys / "password"]
    cert = subprocess.check_output(["keytool", "-exportcert", *args])
    if digests != [hashlib.sha256(cert).hexdigest().encode()]:
        raise ValueError("Recovered certificate differs from the trusted APK.")
    # Prove access to the private key without producing a distributable APK.
    request = subprocess.check_output(["keytool", "-certreq", *args])
    proof = subprocess.run(["openssl", "req", "-verify", "-noout"], input=request, check=True, capture_output=True)
    if b"verify OK" not in proof.stderr + proof.stdout:
        raise ValueError("Recovered key failed the signing check.")
    public = subprocess.check_output(["openssl", "req", "-pubkey", "-noout"], input=request)
    expected = subprocess.check_output(["openssl", "x509", "-inform", "DER", "-pubkey", "-noout"], input=cert)
    if public != expected:
        raise ValueError("Recovered private key does not match the APK certificate.")


def passphrase():
    # Refuse to fall back to an echoed prompt on a noninteractive terminal.
    warnings.simplefilter("error", getpass.GetPassWarning)
    phrase = getpass.getpass("Archive passphrase: ")
    if len(phrase) < 16 or any(c in phrase for c in "\r\n\0"):
        raise ValueError("Use a separate strong passphrase of at least 16 characters.")
    return phrase.encode()


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["rehearse", "backup", "verify", "restore"])
    parser.add_argument("apk", type=Path)
    parser.add_argument("archive", type=Path, nargs="?")
    args = parser.parse_args()
    if (args.action == "rehearse") != (args.archive is None):
        parser.error("Specify an archive path except when rehearsing.")
    keys = Path(os.environ.get("NODEIRA_SIGNING_DIR", Path.home() / ".config/nodeira-signing"))
    checkout = Path(__file__).resolve().parents[3]
    if args.action == "restore" and (keys.exists() or keys.is_symlink() or keys.resolve().is_relative_to(checkout)):
        raise ValueError("Choose an unused NODEIRA_SIGNING_DIR. Existing keys are never replaced.")
    if args.action == "backup" and (args.archive.resolve().is_relative_to(checkout) or
                                    args.archive.resolve().is_relative_to(keys.resolve())):
        raise ValueError("Choose an archive outside the checkout and signing directory.")
    with tempfile.TemporaryDirectory(dir="/dev/shm", prefix="nodeira-sign-") as tmp, ExitStack() as cleanup:
        home = Path(tmp)
        cleanup.callback(subprocess.run, ["gpgconf", "--homedir", tmp, "--kill", "gpg-agent"], check=True)
        phrase = secrets.token_hex(32).encode() if args.action == "rehearse" else passphrase()
        if args.action in ("backup", "rehearse"):
            if args.action == "backup" and phrase != getpass.getpass("Repeat passphrase: ").encode():
                raise ValueError("Passphrases differ.")
            encrypted = crypt(home, pack(keys), phrase)
        else:
            if args.archive.stat().st_size > LIMIT:
                raise ValueError("Oversized archive.")
            encrypted = args.archive.read_bytes()
        payload = crypt(home, encrypted, phrase, decrypt=True)
        unpack(payload, home)
        verify(home, args.apk.resolve())
        if args.action == "backup":
            with args.archive.open("xb") as output:
                output.write(encrypted)
                output.flush()
                os.fsync(output.fileno())
        elif args.action == "restore":
            keys.mkdir(mode=0o700, parents=True)
            unpack(payload, keys)
    print("Signing recovery check passed." if args.action != "rehearse" else
          "Signing rehearsal passed. No backup retained.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, zipfile.BadZipFile, subprocess.CalledProcessError, getpass.GetPassWarning) as exc:
        raise SystemExit(str(exc))
