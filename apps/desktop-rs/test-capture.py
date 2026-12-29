"""Run with python3 test-capture.py path/to/nodeira-notes.deb."""
import configparser
import json
import os
from pathlib import Path
import signal
import shlex
import sqlite3
import subprocess as sp
import sys
import tempfile
import time


def wait_for(read):
    end = time.monotonic() + 8
    while time.monotonic() < end:
        result = read()
        if result:
            return result
        time.sleep(.015)
    raise TimeoutError(read)


def exercise(root):
    database = root / "profile/workspace.sqlite3"

    def pages():
        if not database.exists():
            return []
        with sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True) as db:
            if not db.execute("PRAGMA table_info(local_pages)").fetchone():
                return []
            return [json.loads(row[0]) for row in db.execute("SELECT body FROM local_pages")]

    def bodies():
        rows = pages()
        assert len({p["folder"] for p in rows}) <= 1
        return sorted("".join(run["text"] for run in p["editor"]["blocks"][0]["content"])
                      for p in rows)

    other = wait_for(lambda: sp.run(
        ["xdotool", "search", "--onlyvisible", "--name", "^Other app$"],
        stdout=sp.PIPE, check=False).stdout.splitlines())[0]
    expected = []
    for i in range(10):
        if i < 9:
            sp.run(["xdotool", "windowactivate", "--sync", other], check=True, timeout=3)
        started = time.monotonic()
        shortcut = "ctrl+shift+q" if i < 9 else "ctrl+shift+n"
        sp.run(["xdotool", "key", shortcut], check=True)
        wait_for(lambda: sp.getoutput("xdotool getactivewindow getwindowname").startswith("Nodeira"))
        time.sleep(.1)
        assert bodies() == expected, "Empty draft reached SQLite"
        note = f"capture{i}"
        expected.append(note)
        sp.run(["xdotool", "type", "--delay", "20", note], check=True)
        wait_for(lambda: bodies() == expected)
        elapsed = time.monotonic() - started
        mode = "cold" if not i else "shortcut" if i == 9 else "forwarded"
        print(f"{mode} to persisted text {elapsed:.3f}s", flush=True)
        assert elapsed < 3

    def key(name):
        sp.run(["xdotool", "key", name], check=True)
        time.sleep(.2)

    # Repeated triggers should leave one draft. Escape should return to
    # the same page and cursor, even after dismissing the slash menu.
    key("ctrl+shift+n")
    key("ctrl+shift+n")
    sp.run(["xdotool", "type", "--delay", "65", "/h1"], check=True)
    time.sleep(.25)
    key("Escape")
    key("Escape")
    assert bodies() == expected
    sp.run(["xdotool", "type", "resumed"], check=True)
    expected[-1] += "resumed"
    wait_for(lambda: bodies() == expected)
    key("ctrl+shift+n")
    key("alt+F4")
    wait_for(lambda: sp.run(["xdotool", "search", "--onlyvisible", "--name", "^Nodeira"],
                            stdout=sp.DEVNULL).returncode == 1)
    assert bodies() == expected
    print("Verified draft cancellation, editor resumption and close without saving")


def main():
    if sys.argv[1:2] != ["--isolated"]:
        os.execvp("xvfb-run", ["xvfb-run", "-a", sys.executable, __file__, "--isolated", *sys.argv[1:]])
    package = Path(sys.argv[2]).resolve()
    sp.run(["sha256sum", "-c", package.name + ".sha256"], cwd=package.parent, check=True)
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        sp.run(["dpkg-deb", "-x", package, root], check=True)
        entry = root / "usr/share/applications/nodeira-native.desktop"
        sp.run(["desktop-file-validate", entry], check=True)
        config = configparser.ConfigParser()
        config.read(entry)
        action = shlex.split(config["Desktop Action Capture"]["Exec"])
        assert action == ["nodeira-notes", "--capture"]
        launcher = root / "usr/bin" / action[0]
        original = launcher.read_text()
        binary = "/usr/lib/nodeira-notes/nodeira-desktop"
        assert binary in original
        launcher.write_text(original.replace(binary, shlex.quote(directory + binary)))
        action[0] = str(launcher)
        for key in ("NODEIRA_DEMO", "WAYLAND_DISPLAY"):
            os.environ.pop(key, None)
        os.environ.update(NODEIRA_PROFILE=str(root / "profile"), NODEIRA_OFFLINE="1",
                          WINIT_UNIX_BACKEND="x11", LIBGL_ALWAYS_SOFTWARE="1")
        os.environ["XDG_CONFIG_HOME"] = str(root / "config")
        rc = root / "rc.xml"
        rc.write_text(f"""<openbox_config xmlns="http://openbox.org/3.4/rc">
          <keyboard><keybind key="A-F4"><action name="Close"/></keybind>
          <keybind key="C-S-q"><action name="Execute">
          <command>{shlex.join(action)}</command></action></keybind></keyboard>
          </openbox_config>""")
        wm = sp.Popen(["openbox", "--config-file", rc], start_new_session=True)
        try:
            wait_for(lambda: "window id" in sp.getoutput("xprop -root _NET_SUPPORTING_WM_CHECK"))
            other = sp.Popen(["xmessage", "-title", "Other app", "Focus target"])
            try:
                exercise(root)
            finally:
                other.terminate()
                other.wait(timeout=3)
        finally:
            os.killpg(wm.pid, signal.SIGTERM)
            wm.wait(timeout=5)


if __name__ == "__main__":
    main()
