#!/usr/bin/env bash
# Exercise only the built-in demo vault on a disposable 1x Linux display.
set -eu
cd "$(dirname "$0")"
if [[ ${1:-} != --isolated ]]; then
    exec xvfb-run -a -s '-screen 0 1200x800x24' bash "$PWD/test-tree.sh" --isolated
fi
export NODEIRA_PROFILE="$(mktemp -d "$PWD/target/tree.XXXXXX")/profile"
unset NODEIRA_DEVICE_FILE NODEIRA_SYNC_TOKEN NODEIRA_SYNC_URL WAYLAND_DISPLAY
export NODEIRA_DEMO=1 WINIT_UNIX_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1
start() {
 "${NODEIRA_TEST_BINARY:-target/debug/nodeira-desktop}" >"$(dirname "$NODEIRA_PROFILE")/app.log" 2>&1 &
 pid=$!
 win=$(timeout 12 xdotool search --sync --onlyvisible --pid "$pid" | head -1)
 xdotool windowfocus "$win"
 sleep 1
}
trap 'kill "$pid" 2>/dev/null || true' EXIT
echo "$NODEIRA_PROFILE"
start
keys() { xdotool key --delay 160 "$@"; sleep .45; }

verify() {
python3 - "$NODEIRA_PROFILE" "$1" <<'PY'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1] + "/workspace.sqlite3")
active, vaults = json.loads(db.execute("SELECT body FROM workspace_layout").fetchone()[0])
v = vaults[active][0]
folders = {f["name"]: f for f in v["folders"]}
entries = [json.loads(row[0]) for row in db.execute("SELECT body FROM local_pages")]
pages = {e["editor"]["title"]: e for e in entries}
stage = sys.argv[2]
projects = folders["Projects"]
nodeira = folders["Notebook" if stage == "root" else "Nodeira"]
vigara = folders["Vigara"]
assert projects["parent"] is None
assert nodeira["parent"] == (projects if stage == "page" else vigara)["id"]
assert vigara["parent"] == projects["id"]
assert pages["Roadmap"]["folder"] == nodeira["id"]
assert pages["Desktop release"]["folder"] == (None if stage == "root" else projects["id"])
assert pages["Desktop release"]["editor"]["properties"]["pinned"] is True
if stage == "root":
    assert v["active"] == pages["Roadmap"]["editor"]["id"]
print("Verified", stage)
PY
}
keys F6 ctrl+m Home Escape F6
keys F6 ctrl+m Home Down Return
verify page
drag() {
 xdotool mousemove --window "$win" 166 "$1"
 sleep .2
 xdotool mousedown 1
 sleep .2
 xdotool mousemove --window "$win" 198 "$1"
 sleep .2
 xdotool mousemove --window "$win" "$2" "$3"
 sleep .35
 xdotool mouseup 1
 sleep .45
}
drag 249 153 350

verify branch
# Reject a cycle, then move a pinned note to the vault root.
drag 249 171 283
verify branch
drag 139 82 181
keys F6 Home Down Right Right F2
keys ctrl+a
xdotool type --delay 50 Notebook
keys Return
keys F6 Home Down Right Right Right Return
verify root
kill "$pid"
wait "$pid" || true
start
verify root
