#!/usr/bin/env bash
# Linux smoke test at 1x scaling with a fresh isolated profile.
set -eu
cd "$(dirname "$0")"
if [[ ${1:-} != --isolated ]]; then
    exec xvfb-run -a -s '-screen 0 1200x800x24' bash "$PWD/test-blocks.sh" --isolated
fi
export NODEIRA_PROFILE="$(mktemp -d "$PWD/target/blocks.XXXXXX")/profile"
unset NODEIRA_DEVICE_FILE NODEIRA_SYNC_TOKEN NODEIRA_SYNC_URL WAYLAND_DISPLAY NODEIRA_DEMO
export WINIT_UNIX_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1
start() {
 "${NODEIRA_TEST_BINARY:-target/debug/nodeira-desktop}" "$@" >"$(dirname "$NODEIRA_PROFILE")/app.log" 2>&1 &
 pid=$!
 win=$(timeout 12 xdotool search --sync --onlyvisible --pid "$pid" |head -1)
 if [ -z "$win" ];then cat "$(dirname "$NODEIRA_PROFILE")/app.log";exit 1;fi
 xdotool windowfocus "$win"
 sleep 1
}
trap 'kill "$pid" 2>/dev/null || true' EXIT
echo "$NODEIRA_PROFILE"
verify() {
python3 - "$NODEIRA_PROFILE" "$1" <<'PY'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1] + "/workspace.sqlite3")
if sys.argv[2] == "query":
    assert db.execute("SELECT count(*) FROM local_pages").fetchone() == (0,)
    print("Verified unsaved slash query")
    sys.exit(0)
[(body,)] = db.execute("SELECT body FROM local_pages")
blocks = json.loads(body)["editor"]["blocks"]
rows = [(b["kind"], "".join(r["text"] for r in b["content"])) for b in blocks]
heading = ("core.heading", "Weekend")
task = ("core.check", "Pack bags")
widget = ("core.task-summary", "")
after = ("core.paragraph", "After")
expected = {
    "insert": [heading, task, widget, after],
    "drag": [after, heading, task, widget],
    "style": [heading, ("core.bullet", "After move"), task, widget],
}
assert rows == expected[sys.argv[2]], rows
print("Verified", sys.argv[2])
PY
}
start --capture
xdotool type --delay 65 /h1
sleep .55
verify query
xdotool key Return
sleep .3
xdotool type --delay 45 'Weekend'
xdotool key Return
sleep .3
xdotool type --delay 50 /task
xdotool key Return
sleep .3
xdotool type --delay 45 'Pack bags'
xdotool key ctrl+Return
sleep .3
xdotool type --delay 50 /summary
xdotool key Return
sleep .3
xdotool type --delay 55 'After'
sleep .4
verify insert
xdotool mousemove --window "$win" 345 494
sleep .25
xdotool mousedown 1
sleep .15
xdotool mousemove --window "$win" 400 425
sleep .25
xdotool mousemove --window "$win" 415 302
sleep .3
xdotool mouseup 1
sleep .6
verify drag
xdotool key ctrl+z
sleep .35
verify insert
xdotool key ctrl+y
sleep .35
verify drag
xdotool key alt+shift+Down
sleep .35
xdotool key ctrl+alt+8
sleep .35
xdotool type --delay 60 ' move'
sleep .6
verify style
