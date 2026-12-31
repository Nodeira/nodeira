"""Install two signed candidates on a fresh emulator paired to Go's disposable TLS server."""
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import time

from emulator_ui import confirm, control, package, serial, shell

production = package + ".production"
apk = Path(__file__).parent / "build/outputs/apk"
previous = Path(os.environ["NODEIRA_TEST_UPDATE"])
invite = Path(sys.argv[1]) / "invite.json"
port = "tcp:" + str(int(sys.argv[2]))


def adb(*args):
    return subprocess.run(["adb", "-s", serial, *args], check=True, timeout=75, stdout=subprocess.PIPE).stdout


def version():
    result = shell("dumpsys", "package", production)
    return int(re.search(rb"versionCode=(\d+)", result)[1])


def launch():
    shell("am", "start", "-W", "-n", production + "/" + package + ".MainActivity")


def packing():
    control("Synced")
    control("Switch vault", tap=True)
    control("Development", tap=True)
    control("Packing", tap=True)
    control("Passport")


assert previous.is_file()
assert shell("getprop", "ro.kernel.qemu").strip() == b"1"
if package.encode() in shell("pm", "list", "packages", package):
    raise SystemExit("Use a fresh emulator without Nodeira Notes")
adb("install", str(apk / "pilot/notes-pilot.apk"))
adb("install", str(previous))
old = version()
adb("push", str(invite), "/sdcard/Download/invite.json")
shell("am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
      "-d", "file:///sdcard/Download/invite.json")
adb("reverse", port, port)
connected = True
try:
    launch()
    control("Pair this phone", tap=True)
    control("Import file", tap=True)
    try:
        control("invite.json", tap=True)
    except RuntimeError:
        control("Show roots", tap=True)
        control("Downloads", tap=True)
        control("invite.json", tap=True)
    packing()
    print("Paired signed build", old, "and downloaded desktop checklist")
    shell("am", "force-stop", production)
    adb("install", "-r", str(apk / "release/notes-release.apk"))
    new = version()
    assert new > old
    launch()
    control("Update available · build 314")
    control("Later", tap=True)
    print("Production update notice received over private HTTPS")
    packing()
    control("Note actions", tap=True)
    control("Page links", tap=True)
    control("Unlink")
    control("note.ogg", tap=True)
    control("Page links", tap=True)
    control("Packing")
    print("Updated to", new, "with desktop link and backlink preserved")
    control("Done", tap=True)
    control("Back", tap=True)
    control("Done", tap=True)
    control("New note", tap=True)
    assert b"Update available" not in shell("cat", "/sdcard/nodeira-ui.xml"), "Dismissed notice returned"
    control("Title", tap=True)
    shell("input", "text", "AfterUpgrade")
    control("Done", tap=True)
    time.sleep(3)
    control("Synced")
    control("Switch vault", tap=True)
    control("Work", tap=True)
    control("Review Habit Tracker settings", tap=True)
    control("Remove Walk", tap=True)
    control("Save", tap=True)
    time.sleep(3)
    control("Synced")
    shell("am", "force-stop", production)
    launch()
    control("Synced")
    control("Switch vault", tap=True)
    control("Work", tap=True)
    control("Habit Tracker settings", tap=True)
    control("Restore")
    print("Resolved excess habits after upgrade and reopened the preserved item")
    shell("am", "force-stop", production)
    adb("reverse", "--remove", port)
    connected = False
    launch()
    control("Offline")
    control("New note", tap=True)
    control("Title", tap=True)
    shell("input", "text", "PhoneOnlyDraft")
    control("Done", tap=True)
    control("Switch vault", tap=True)
    control("Export recovery copy", tap=True)
    control("Choose location", tap=True)
    try:
        control("SAVE", tap=True)
    except RuntimeError:
        control("Save", tap=True)
    control("OK", tap=True)
    paths = shell("find", "/sdcard/Download", "-name", "'*.nodeira*'").decode().splitlines()
    assert len(paths) == 1, paths
    data = adb("exec-out", "cat", paths[0])
    assert data.startswith(b"NODEIRA-PHONE-1\n")
    assert hashlib.sha256(data[:-32]).digest() == data[-32:]
    assert b"PhoneOnlyDraft" in data and b"AfterUpgrade" in data and b"Packing" in data
    assert b"BEGIN CERTIFICATE" not in data and b"invite_" not in data
    print("Verified signed offline export with Android-only draft and desktop records")
    if os.environ.get("NODEIRA_EMULATOR_PIN"):
        shell("am", "force-stop", production)
        launch()
        control("Switch vault", tap=True)
        control("Enable app lock", tap=True)
        confirm()
        shell("am", "force-stop", production)
        launch()
        control("Nodeira is locked", private=True)
        control("Unlock", tap=True, private=True)
        confirm()
        control("Switch vault", tap=True)
        control("Disable app lock", tap=True)
        confirm()
        shell("am", "force-stop", production)
        launch()
        control("Switch vault")
        print("Signed production app lock survived restart and authenticated disable")
    shell("am", "start", "-W", "-n", package + "/.MainActivity")
    control("Pair this phone")
    print("Pilot remains separate from upgraded production")
finally:
    if connected:
        subprocess.run(["adb", "-s", serial, "reverse", "--remove", port], check=False)
