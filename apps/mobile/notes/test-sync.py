"""Called by Go TestReplicas with an isolated database and a fresh emulator."""
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

package = "com.deranjer.nodeira.notes"
serial = os.environ["ANDROID_SERIAL"]
root, port = Path(sys.argv[1]), "tcp:" + str(int(sys.argv[2]))
if not serial.startswith("emulator-"):
    raise SystemExit("Requires a disposable emulator")


def adb(*args):
    return subprocess.run(["adb", "-s", serial, *args], check=True, stdout=subprocess.PIPE, timeout=45).stdout


def launch():
    adb("shell", "am", "start", "-W", "-n", package + "/.MainActivity")


def tap(label, retries=4, optional=False):
    for _ in range(retries):
        time.sleep(.6)
        result = adb("shell", "uiautomator", "dump", "/sdcard/notes-sync.xml")
        if b"/sdcard/notes-sync.xml" not in result:
            continue
        tree = ET.fromstring(adb("exec-out", "cat", "/sdcard/notes-sync.xml"))
        for node in tree.iter("node"):
            if label in (node.get("text"), node.get("content-desc"), node.get("class")):
                x, y, w, h = map(int, re.findall(r"\d+", node.get("bounds")))
                adb("shell", "input", "tap", str((x+w)//2), str((y+h)//2))
                return True
    if optional:
        return False
    raise RuntimeError(f"Missing control {label}")


def pick(name):
    if not tap(name, 1, True):
        tap("Show roots")
        tap("Downloads")
        tap(name)


def checkpoint():
    adb("shell", "am", "force-stop", package)
    db = root / "checkpoint.db"
    db.write_bytes(adb("exec-out", "run-as", package, "cat", "no_backup/notes.sqlite3"))
    with sqlite3.connect(db) as conn:
        records = {}
        for key, chunk in conn.execute("SELECT id,data FROM records ORDER BY id,part"):
            records.setdefault(key, bytearray()).extend(chunk)
    return {key: json.loads(value) for key, value in records.items()}


if package.encode() in adb("shell", "pm", "list", "packages", package):
    raise SystemExit("Use a fresh emulator without Notes")
adb("install", str(Path(__file__).parent / "build/outputs/apk/debug/notes-debug.apk"))
(root / "AndroidOffline.md").write_bytes(b"# Android offline\r\n")
for filename in ("invite.json", "AndroidOffline.md"):
    adb("push", str(root / filename), "/sdcard/Download/" + filename)
    adb("shell", "am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
        "-d", "file:///sdcard/Download/" + filename)

adb("reverse", port, port)
try:
    launch()
    tap("Pair this phone")
    tap("Import file")
    pick("invite.json")
    for _ in range(25):
        if (root / "next").exists():
            break
        time.sleep(1)
    assert (root / "next").exists(), "Initial page did not reach the continuation"
    initial = checkpoint()
    assert len(initial) == 129 and initial[""]["pending"]["after"] == initial[""]["cursor"]
    print("First 128 records and cursor survived interruption")
    (root / "resume").touch()
    launch()
    time.sleep(8)
    restored = checkpoint()
    assert len(restored) > 140 and restored[""].get("pending") is None
    assert restored[""]["cursor"] > initial[""]["cursor"]
    print("Initial download resumed after restart")
    adb("reverse", "--remove", port)
    launch()
    tap("Folders")
    tap("New folder in Vault root")
    tap("android.widget.EditText")
    adb("shell", "input", "text", "OfflineFolder")
    tap("Save folder")
    tap("OfflineFolder")
    tap("Add attachment")
    tap("Import file")
    pick("AndroidOffline.md")
    tap("AndroidOffline.md")
    time.sleep(1)
    state = checkpoint()
    key, = [k for k,r in state.items() if k and r["current"].get("entry",{}).get("editor",{}).get("title") == "AndroidOffline.md"]
    assert state[key]["rev"] == 0
    owner = state[key]["current"]["vault"]
    folder = state[key]["current"]["entry"]["folder"]
    assert any(f["id"] == folder and f["name"] == "OfflineFolder" for f in state[owner]["current"]["folders"])
    print("Imported file queued in a new folder while disconnected")
    adb("reverse", port, port)
    launch()
    time.sleep(10)
    synced = checkpoint()
    assert synced[owner]["base"] == synced[owner]["current"]
    uploaded = synced[key]
    assert uploaded["current"]["entry"]["folder"] == folder
    assert uploaded["rev"] > 0 and uploaded["base"] == uploaded["current"]
    print("File upload acknowledged on reconnect")
finally:
    subprocess.run(["adb", "-s", serial, "reverse", "--remove", port], check=False)
