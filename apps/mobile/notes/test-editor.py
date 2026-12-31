"""Keyboard and toolbar smoke test on a fresh disposable English emulator."""
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time
import uuid
from emulator_ui import control, launch, package, serial, shell


def adb(*args, data=None):
    return subprocess.run(["adb", "-s", serial, *args], input=data, stdout=subprocess.PIPE,
                          check=True, timeout=50).stdout


def key(code):
    shell("input", "keyevent", code)
    time.sleep(.6)


assert shell("getprop", "ro.kernel.qemu").strip() == b"1"
if package.encode() in shell("pm", "list", "packages", package):
    raise SystemExit("Use a fresh emulator without Nodeira Notes")
adb("install", str(Path(__file__).parent / "build/outputs/apk/debug/notes-debug.apk"))
vault = str(uuid.uuid4())
metadata = dict(vault=vault, name="Editing", folders=[])
fixture = dict(server=str(uuid.uuid4()), cursor=1, rows={vault: dict(rev=1, base=metadata, current=metadata)})
shell("run-as", package, "mkdir", "-p", "no_backup")
adb("shell", f"run-as {package} sh -c 'cat > no_backup/replica.json'", data=json.dumps(fixture).encode())
launch()
control("New note", tap=True)
control("Title", tap=True)
shell("input", "text", "Draft")
control("Start writing…", tap=True)
shell("input", "text", "Alpha")
control("Alpha")
key("ENTER")
shell("input", "text", "Beta")
control("2 blocks")
control("Beta")
key("MOVE_HOME")
key("DEL")
control("AlphaBeta")
control("Undo", tap=True)
control("2 blocks")
control("Redo", tap=True)
control("AlphaBeta", tap=True)
control("Block style", tap=True)
try:
    control("Heading", tap=True)
except RuntimeError:
    # The first tap can dismiss the selection handle on this emulator.
    control("Block style", tap=True)
    control("Heading", tap=True)
control("Done", tap=True)
time.sleep(1)
shell("am", "force-stop", package)
with tempfile.TemporaryDirectory() as root:
    db = Path(root) / "notes.db"
    db.write_bytes(adb("exec-out", "run-as", package, "cat", "no_backup/notes.sqlite3"))
    with sqlite3.connect(db) as conn:
        rows = conn.execute("SELECT data FROM records WHERE id NOT IN ('',?) ORDER BY part", (vault,))
        page = json.loads(b"".join(r[0] for r in rows))["current"]["entry"]["editor"]
        assert page["title"] == "Draft"
        block, = page["blocks"]
        assert block["kind"] == "core.heading" and block["props"]["level"] == 2
        assert "".join(run["text"] for run in block["content"]) == "AlphaBeta"
launch()
control("Draft")
print("Split, Backspace join, undo, redo, heading and SQLite restart verified")

control("New note", tap=True)
control("Title", tap=True)
shell("input", "text", "Second")
control("Note actions", tap=True)
control("Page links", tap=True)
control("Link", tap=True)
control("Linked · Vault root")
control("Draft", tap=True)
control("AlphaBeta")
control("Note actions", tap=True)
control("Page links", tap=True)
control("Backlink · Vault root")
control("Done", tap=True)
control("Back", tap=True)
control("Second")
control("Done", tap=True)
time.sleep(1)
shell("am", "force-stop", package)
launch()
control("Second", tap=True)
control("Note actions", tap=True)
control("Page links", tap=True)
control("Linked · Vault root")
control("Unlink", tap=True)
control("Link")
control("Done", tap=True)
control("Undo", tap=True)
control("Note actions", tap=True)
control("Page links", tap=True)
control("Linked · Vault root")
print("Offline link, backlink, navigation, restart and undo verified")
