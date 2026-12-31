"""Run after test-storage.py on a disposable English emulator configured with a test PIN."""
import time
from emulator_ui import confirm, control, credential_prompt, launch, package, shell


def unlock():
    control("Unlock", tap=True, private=True)
    confirm()


if __name__ == "__main__":
    assert shell("getprop", "ro.kernel.qemu").strip() == b"1"
    launch()
    control("Switch vault", tap=True)
    control("Enable app lock", tap=True)
    confirm()
    control("Offline draft", tap=True)
    control("Done")
    shell("input", "keyevent", "HOME")
    time.sleep(1)
    launch()
    control("Unlock", tap=True, private=True)
    time.sleep(2)
    shell("input", "keyevent", "BACK")
    time.sleep(1)
    if credential_prompt():
        shell("input", "keyevent", "BACK")
    unlock()
    control("Done")
    control("Offline draft")
    print("Reopened editor after background lock and canceled unlock")
    shell("am", "force-stop", package)
    launch()
    control("Nodeira is locked", private=True)
    shell("am", "start", "-W", "-a", "android.intent.action.SEND", "-t", "text/plain",
          "--es", "android.intent.extra.TEXT", "LockFixture", "-p", package)
    unlock()
    control("LockFixture")
    control("Cancel", tap=True)
    control("Nodeira is locked", private=True)
    shell("am", "start", "-W", "-n", package + "/.CaptureActivity")
    control("Nodeira is locked", private=True)
    shell("input", "keyevent", "BACK")
    unlock()
    control("Switch vault", tap=True)
    control("Disable app lock", tap=True)
    confirm()
    shell("am", "force-stop", package)
    launch()
    control("Offline draft")
    print("Cold start, share, widget entry point and authenticated disable verified")
