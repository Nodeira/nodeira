"""Upgrade production and exercise two isolated feeds on a fresh emulator."""
import os
from pathlib import Path
import subprocess
import sys
import time
from emulator_ui import control, package, serial, shell

production = package + ".production"
apk = Path(__file__).parent / "build/outputs/apk/release/notes-release.apk"
port = "tcp:" + str(int(sys.argv[2]))


def adb(*args):
    subprocess.run(["adb", "-s", serial, *args], check=True, timeout=90)


def launch():
    shell("am", "start", "-W", "-n", production + "/" + package + ".MainActivity")


def pair(name):
    filename = name + ".json"
    adb("push", str(Path(sys.argv[1]) / filename), "/sdcard/Download/" + filename)
    shell("am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
          "-d", "file:///sdcard/Download/" + filename)
    control("Pair this phone", tap=True)
    control("Import file", tap=True)
    try:
        control(filename, tap=True)
    except RuntimeError:
        control("Show roots", tap=True)
        control("Downloads", tap=True)
        control(filename, tap=True)
    control("Synced")
    control("Alpha" if name == "Return" else name)


def logout():
    control("Switch vault", tap=True)
    control("Account", tap=True)
    control("Export everything")
    control("Username")
    control("Password")
    control("Sign out on this phone", tap=True)
    control("Sign in")
    shell("am", "force-stop", production)
    launch()
    control("Sign in")


assert shell("getprop", "ro.kernel.qemu").strip() == b"1"
if production.encode() in shell("pm", "list", "packages", production):
    raise SystemExit("Use a fresh emulator")
adb("install", os.environ["NODEIRA_TEST_SWITCH"])
adb("reverse", port, port)
try:
    launch()
    pair("Alpha")
    shell("am", "force-stop", production)
    adb("install", "-r", str(apk))
    launch()
    control("Alpha")
    print("Updated signed installation and retained original vault")
    adb("reverse", "--remove", port)
    control("New note", tap=True)
    control("Title", tap=True)
    shell("input", "text", "AlphaDraft")
    control("Done", tap=True)
    control("AlphaDraft")
    logout()
    print("Signed out offline, original notes hidden after restart")
    adb("reverse", port, port)
    pair("Beta")
    assert b"AlphaDraft" not in shell("cat", "/sdcard/nodeira-ui.xml")
    logout()
    pair("Return")
    control("AlphaDraft")
    time.sleep(2)
    control("Synced")
    print("Restored original draft after second account")
finally:
    subprocess.run(["adb", "-s", serial, "reverse", "--remove", port], check=False)
