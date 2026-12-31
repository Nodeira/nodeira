"""UI checks for the disposable Notes debug emulator."""
import os
import re
import subprocess
import time
import xml.etree.ElementTree as ET

serial = os.environ["ANDROID_SERIAL"]
package = "com.deranjer.nodeira.notes"
if not re.fullmatch("emulator-[0-9]+", serial):
    raise SystemExit("Use a disposable emulator")


def shell(*args):
    return subprocess.run(["adb", "-s", serial, "shell", *args], stdout=subprocess.PIPE,
                          check=True, timeout=40).stdout


def control(label, tap=False, private=False):
    for _ in range(5):
        time.sleep(.6)
        path = "/sdcard/nodeira-ui.xml"
        if path.encode() not in shell("uiautomator", "dump", path):
            continue
        xml = shell("cat", path)
        tree = ET.fromstring(xml)
        for node in tree.iter("node"):
            if label in (node.get("text"), node.get("content-desc")):
                if private:
                    for item in (b"Offline draft", b"Storage test", b"LockFixture", b"Save note", b"PhoneOnlyDraft", b"AfterUpgrade", b"Packing"):
                        assert item not in xml, "Private content exposed on lock screen"
                if tap:
                    x, y, w, h = map(int, re.findall(r"\d+", node.get("bounds")))
                    shell("input", "tap", str((x+w)//2), str((y+h)//2))
                return
    raise RuntimeError("Missing control " + label)


def launch():
    shell("am", "start", "-W", "-n", package + "/.MainActivity")


def credential_prompt():
    # API 29 delegates PIN entry to Android Settings. Newer images use
    # the System UI prompt. Never send test digits into the Notes activity.
    api = int(shell("getprop", "ro.build.version.sdk").strip())
    window = (b"com.android.settings/com.android.settings.password.ConfirmLockPassword}"
              if api == 29 else b"BiometricPrompt}")
    focus = shell("dumpsys", "window")
    return any(b"mCurrentFocus=Window{" in line and line.rstrip().endswith(b" " + window)
               for line in focus.splitlines())


def confirm():
    pin = os.environ["NODEIRA_EMULATOR_PIN"]
    if not re.fullmatch("[0-9]{4,12}", pin) or shell("getprop", "ro.kernel.qemu").strip() != b"1":
        raise SystemExit("Use a synthetic PIN on a disposable emulator")
    time.sleep(2)
    if not credential_prompt():
        raise RuntimeError("Expected Android System UI")
    shell("input", "text", pin)
    shell("input", "keyevent", "ENTER")
    time.sleep(2)
