"""Rehearse recovery with a disposable signing identity. No production keys needed."""
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
from unittest.mock import patch

import signing_recovery as recovery


def check(apk, root):
    source = root / "fixture"
    archive = root / "backup.gpg"
    phrase = secrets.token_hex(24)
    os.environ["NODEIRA_SIGNING_DIR"] = str(source)
    subprocess.run(["bash", Path(__file__).with_name("signing.sh"), "init"], check=True)
    signed = root / "fixture.apk"
    subprocess.run([Path(os.environ["ANDROID_BUILD_TOOLS"]) / "apksigner", "sign",
                    "--ks", source / "notes.p12", "--ks-pass", "file:" + str(source / "password"),
                    "--out", signed, apk], check=True)

    def run(action, password=phrase, reject=False, trusted=signed):
        argv = ["test", action, str(trusted)]
        if action != "rehearse":
            argv.append(str(archive))
        with patch.object(sys, "argv", argv), patch("getpass.getpass", return_value=password):
            try:
                recovery.main()
            except (ValueError, FileExistsError):
                if not reject:
                    raise
            else:
                assert not reject, action + " unexpectedly succeeded"

    run("rehearse")
    assert not archive.exists()
    run("backup")
    original = archive.read_bytes()
    assert (source / "password").read_bytes().strip() not in original
    assert archive.stat().st_mode & 0o777 == 0o600
    run("backup", reject=True)
    assert archive.read_bytes() == original
    run("restore", reject=True)
    target = root / "restored"
    os.environ["NODEIRA_SIGNING_DIR"] = str(target)
    run("restore", password=secrets.token_hex(24), reject=True)
    archive.write_bytes(original[:-10])
    run("restore", reject=True)
    assert not target.exists()
    archive.write_bytes(original)
    run("verify")
    assert not target.exists()
    run("restore")
    assert target.stat().st_mode & 0o777 == 0o700
    for name in recovery.FILES:
        assert (target / name).stat().st_mode & 0o777 == 0o600
        assert (target / name).read_bytes() == (source / name).read_bytes()
    os.environ["NODEIRA_SIGNING_DIR"] = str(root / "other")
    subprocess.run(["bash", Path(__file__).with_name("signing.sh"), "init"], check=True)
    run("rehearse", reject=True)
    print("Verified encryption, identity continuity, permissions, corruption and overwrite protection")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        check(Path(sys.argv[1]).resolve(), Path(directory))
