#!/usr/bin/env bash
# Seed a synthetic merge in a disposable demo profile, then resolve it through the UI.
set -eu
cd "$(dirname "$0")"
if [[ ${1:-} != --isolated ]]; then
    exec xvfb-run -a -s '-screen 0 1200x800x24' bash "$PWD/test-settings.sh" --isolated
fi
export NODEIRA_PROFILE="$(mktemp -d "$PWD/target/settings.XXXXXX")/profile"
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
kill "$pid"
wait "$pid" || true
python3 - "$NODEIRA_PROFILE" <<'PY'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1] + "/workspace.sqlite3")
layout = json.loads(db.execute("select body from workspace_layout").fetchone()[0])
custom = {f"custom_{n}": {"label": f"Habit {n}", "position": n, "removed": False} for n in range(9)}
layout[1][0][0]["plugin_settings"] = {"nodeira-habits": {"checkboxes": custom}}
db.execute("update workspace_layout set body=?", (json.dumps(layout).encode(),))
db.commit()
PY
start
click() { xdotool mousemove --window "$win" "$1" "$2" click 1; sleep .5; }
click 1012 229
click 1148 266
click 980 614
kill "$pid"
wait "$pid" || true
start
python3 - "$NODEIRA_PROFILE" <<'PY'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1] + "/workspace.sqlite3")
layout = json.loads(db.execute("select body from workspace_layout").fetchone()[0])
habits = layout[1][0][0]["plugin_settings"]["nodeira-habits"]["checkboxes"]
assert len(habits) == 10 and habits["walk"]["removed"] and habits["custom_8"]["label"] == "Habit 8"
print("Habit review preserved hidden and overflow keys after restart")
PY
