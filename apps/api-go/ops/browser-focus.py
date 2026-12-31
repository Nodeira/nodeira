"""Report the Linux accessibility focus in the isolated Chromium and Rust rehearsal."""
import json
import sys
import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi


def focus(node, alert=""):
    role = node.get_role_name()
    # AT-SPI versions use both "push button" and "button" for PUSH_BUTTON.
    if role == "push button":
        role = "button"
    if role == "alert":
        alert = node.get_name()
    if chooser and role in ("entry", "text") and node.get_state_set().contains(Atspi.StateType.SHOWING):
        yield [role, node.get_name(), Atspi.Text.get_text(node, 0, -1)]
    if native and role == "status bar":
        yield [role, node.get_name(), alert]
    if node.get_state_set().contains(Atspi.StateType.FOCUSED):
        yield [role, node.get_name(), alert]
    for index in range(node.get_child_count()):
        yield from focus(node.get_child_at_index(index), alert)


native = sys.argv[1:] == ["--desktop"]
chooser = sys.argv[1:] == ["--chooser"]
desktop = Atspi.get_desktop(0)
apps = (desktop.get_child_at_index(i) for i in range(desktop.get_child_count()))
target = "" if chooser else "nodeira-desktop" if native else "Chrom"
print(json.dumps([item for app in apps if target in app.get_name() for item in focus(app)]))
