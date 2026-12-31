"""Interrupt a copy of the synthetic test-markdown.sh snapshot during asset staging."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid


def digest(data):
    return hashlib.sha256(data).hexdigest()


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    backup = root / "snapshot"
    shutil.copytree(sys.argv[1], backup)
    index = backup / "manifest.json"
    manifest = json.loads(index.read_bytes())
    entry = json.loads((backup / (manifest["pages"][0]["id"] + ".json")).read_bytes())
    assets = {}
    for size in (32, 16 << 20):
        key = str(uuid.uuid4())
        data = bytes(size)
        assets[key] = digest(data)
        (backup / (key + ".asset")).write_bytes(data)
        entry["editor"]["id"] = key
        entry["file"] = {"kind": "Other", "name": "example.bin", "crlf": False}
        page = json.dumps(entry).encode()
        (backup / (key + ".json")).write_bytes(page)
        manifest["pages"].append(dict(id=key, asset_sha256=assets[key], page_sha256=digest(page)))
    index.write_text(json.dumps(manifest))
    (backup / "manifest.sha256").write_text(digest(index.read_bytes()))

    dest = root / "recovered"
    env = dict(os.environ, NODEIRA_PROFILE=str(dest))
    cmd = ["target/debug/nodeira-desktop", "--restore-vault", backup]
    with subprocess.Popen(cmd, env=env) as app:
        deadline = time.monotonic() + 10
        try:
            while not (dest / "files" / next(iter(assets))).exists():
                assert app.poll() is None and time.monotonic() < deadline
                time.sleep(.001)
        finally:
            app.kill()
    assert app.returncode < 0
    with sqlite3.connect(dest / "workspace.sqlite3") as db:
        assert db.execute("SELECT count(*) FROM local_pages").fetchone() == (0,)
        assert db.execute("SELECT count(*) FROM workspace_layout").fetchone() == (0,)
    subprocess.run(cmd, env=env, check=True)
    with sqlite3.connect(dest / "workspace.sqlite3") as db:
        assert db.execute("SELECT count(*) FROM local_pages").fetchone() == (3,)
    for key, expected in assets.items():
        assert digest((dest / "files" / key).read_bytes()) == expected
    print("Interrupted restore retried successfully with both original attachments")
