"""Run against a fresh emulator after :notes:assembleDebug. No network required."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time
import uuid

package = "com.deranjer.nodeira.notes"
serial = os.environ["ANDROID_SERIAL"]
if not serial.startswith("emulator-"):
    raise SystemExit("Use a disposable emulator")


def adb(*args, data=None):
    return subprocess.run(["adb", "-s", serial, *args], input=data, stdout=subprocess.PIPE, check=True).stdout


def wait_for_store():
    for attempt in range(50):
        if attempt % 10 == 0:
            adb("shell", "am", "start", "-W", "-n", package + "/.MainActivity")
        result = adb("shell", f"run-as {package} sh -c 'stat -c %s no_backup/notes.sqlite3 2>/dev/null || echo 0'")
        if int(result.strip()) >= 5000000:
            time.sleep(2)
            return
        time.sleep(1)
    raise RuntimeError("Legacy fixture was not imported")


def wait_for_note():
    adb("shell", "am", "start", "-W", "-n", package + "/.MainActivity")
    time.sleep(3)
    for attempt in range(16):
        if attempt in (5, 10):
            adb("shell", "am", "start", "-W", "-n", package + "/.MainActivity")
        adb("shell", "uiautomator", "dump", "/sdcard/notes-storage.xml")
        if b"Offline draft" in adb("exec-out", "cat", "/sdcard/notes-storage.xml"):
            return
        time.sleep(1)
    raise RuntimeError("Offline draft did not appear")


if package.encode() in adb("shell", "pm", "list", "packages", package):
    raise SystemExit("Use a clean emulator with Notes uninstalled")
apk = Path(__file__).parent / "build/outputs/apk/debug/notes-debug.apk"
adb("install", str(apk))
adb("shell", "svc", "power", "stayon", "true")
adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
vault, page, server = [str(uuid.uuid4()) for _ in range(3)]
metadata = dict(vault=vault, name="Storage test", folders=[])
editor = dict(schemaVersion=1, title="Offline draft", id=page, blocks=[
    dict(id=str(uuid.uuid4()), kind="core.paragraph", version=1, props={}, content=[], children=[])
], properties={"preserved": "x" * 2500000})
draft = dict(vault=vault, entry=dict(editor=editor, folder=None, file=None))
rows = {vault: dict(rev=1, base=metadata, current=metadata),
        page: dict(rev=0, base=None, current=draft)}
header = dict(server=server, cursor=1, pending=dict(server=server, after=1,
              changes=[dict(id=page, rev=0, data=draft)]))
legacy = json.dumps(dict(header, rows=rows)).encode()
adb("shell", "run-as", package, "mkdir", "-p", "no_backup")
adb("shell", f"run-as {package} sh -c 'cat > no_backup/replica.json'", data=legacy)
wait_for_store()
adb("shell", "am", "force-stop", package)
with tempfile.TemporaryDirectory() as directory:
    db = Path(directory) / "notes.sqlite3"
    db.write_bytes(adb("exec-out", "run-as", package, "cat", "no_backup/notes.sqlite3"))
    with sqlite3.connect(db) as connection:
        assert connection.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        for key, expected in [("", header), *rows.items()]:
            chunks = connection.execute("SELECT data FROM records WHERE id=? ORDER BY part", (key,))
            actual = json.loads(b"".join(r[0] for r in chunks))
            assert actual == expected, key
print("SQLite integrity, draft and pending batch match", flush=True)
assert adb("exec-out", "run-as", package, "cat", "no_backup/replica.json") == legacy
# Make the legacy fixture unavailable to prove the next launch reads SQLite.
adb("shell", "run-as", package, "mv", "no_backup/replica.json", "no_backup/original.json")
wait_for_note()
print("Large draft, pending upload, migration and restart verified")

# Explicitly target only the disposable debug install. Confirm a share is
# staged for review, then save and verify the durable upload queue.
import re
import xml.etree.ElementTree as ET

adb("shell", "am", "start", "-W", "-a", "android.intent.action.SEND",
    "-t", "text/plain", "--es", "android.intent.extra.TEXT", "OfflineShareFixture",
    "-p", package)
time.sleep(2)
adb("shell", "uiautomator", "dump", "/sdcard/capture-test.xml")
ui = ET.fromstring(adb("exec-out", "cat", "/sdcard/capture-test.xml"))
assert ui.find(".//node[@text='OfflineShareFixture']") is not None
button = ui.find(".//node[@text='Save note']")
assert button is not None
left, top, right, bottom = map(int, re.findall(r"\d+", button.get("bounds")))
adb("shell", "input", "tap", str((left + right)//2), str((top + bottom)//2))
time.sleep(3)
adb("shell", "am", "force-stop", package)
with tempfile.TemporaryDirectory() as directory:
    db = Path(directory) / "notes.sqlite3"
    db.write_bytes(adb("exec-out", "run-as", package, "cat", "no_backup/notes.sqlite3"))
    with sqlite3.connect(db) as connection:
        def record(key):
            parts = connection.execute("SELECT data FROM records WHERE id=? ORDER BY part", (key,))
            return json.loads(b"".join(part[0] for part in parts))

        assert record("") == header
        inbox = str(uuid.uuid5(uuid.UUID(vault), "nodeira/inbox"))
        assert record(vault)["current"]["folders"][0]["id"] == inbox
        captured, = [key for key, in connection.execute("SELECT DISTINCT id FROM records") if key not in ("", vault, page)]
        item = record(captured)["current"]["entry"]
        assert item["folder"] == inbox
        assert item["editor"]["blocks"][0]["content"][0]["text"] == "OfflineShareFixture"
print("Offline share saved in Inbox without replacing the pending draft")
