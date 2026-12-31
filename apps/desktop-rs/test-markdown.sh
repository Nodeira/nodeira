#!/usr/bin/env bash
# Run on an isolated display. Coordinates assume the default 1200x800 layout at 1x.
set -eu
cd "$(dirname "$0")"
if [[ ${1:-} != --isolated ]]; then
    exec xvfb-run -a -s '-screen 0 1200x800x24' bash "$PWD/test-markdown.sh" --isolated
fi
export NODEIRA_PROFILE="$(mktemp -d "$PWD/target/markdown.XXXXXX")/profile"
unset NODEIRA_DEVICE_FILE NODEIRA_SYNC_TOKEN NODEIRA_SYNC_URL WAYLAND_DISPLAY NODEIRA_DEMO
export WINIT_UNIX_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1
file="$(dirname "$NODEIRA_PROFILE")/Project.md"
printf '# Project\r\n\r\n- [ ] Test\r\n' > "$file"
start() {
 target/debug/nodeira-desktop "$@" >"$(dirname "$file")/app.log" 2>&1 &
 pid=$!
 win=$(timeout 12 xdotool search --sync --onlyvisible --pid "$pid" |head -1)
 if [ -z "$win" ];then cat "$(dirname "$file")/app.log";exit 1;fi
 xdotool windowfocus "$win"
 sleep 1
}
trap 'kill "${pid:-}" 2>/dev/null || true' EXIT
start --markdown "$file"
echo "$file"
xdotool mousemove --window "$win" 100 245 click 1 key ctrl+End
xdotool type --delay 75 Local
sleep 1

grep -q Local "$NODEIRA_PROFILE/markdown-draft.json"
if grep -q Local "$file"; then exit 1; fi
xdotool key ctrl+s
sleep .5
test ! -e "$NODEIRA_PROFILE/markdown-draft.json"
python3 -c 'import sys,pathlib;assert pathlib.Path(sys.argv[1]).read_bytes()==b"# Project\r\n\r\n- [ ] Test\r\nLocal"' "$file"
xdotool key ctrl+shift+n
sleep .3
xdotool key Escape
sleep .3
xdotool type --delay 65 Draft
sleep .6
kill -9 "$pid"
wait "$pid" 2>/dev/null || true
printf 'Changed externally' > "$file"
start
xdotool key ctrl+s
sleep 1
test "$(cat "$file")" = "Changed externally"
grep -q LocalDraft "$NODEIRA_PROFILE/markdown-draft.json"
xdotool mousemove --window "$win" 52 178 click 1; sleep .5
xdotool mousemove --window "$win" 483 117 click 1; sleep .6
xdotool mousemove --window "$win" 433 449 click 1; sleep 1
xdotool mousemove --window "$win" 409 302 click 1 key End
xdotool type --delay 80 Edited
sleep .7
xdotool mousemove --window "$win" 367 343 click 1
sleep 1

test "$(cat "$file")" = "Changed externally"
python3 - "$NODEIRA_PROFILE" <<'PY'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1] + "/workspace.sqlite3")
[(body,)] = db.execute("SELECT body FROM local_pages")
assert b"Project.md" not in body
heading, task = json.loads(body)["editor"]["blocks"]
assert heading["kind"] == "core.heading"
assert heading["content"][0]["text"] == "ProjectEdited"
assert task["kind"] == "core.check" and task["props"]["checked"]
assert "".join(run["text"] for run in task["content"]) == "Test\nLocalDraft"
print("Markdown recovery, conflict protection, import and editing passed")
PY

# A second process must respect the writer lock. Stop the app and export only
# the vault, keeping the unrelated local Markdown recovery record private.
base=$(dirname "$NODEIRA_PROFILE")
if target/debug/nodeira-desktop --export-vault "$base" 2>"$base/locked.log"; then exit 1; fi
grep -q 'already has a writer' "$base/locked.log"
kill "$pid"
wait "$pid" || true
pid=
snapshot=$(target/debug/nodeira-desktop --export-vault "$base")
test ! -e "$snapshot/markdown-draft.json"
source_profile=$NODEIRA_PROFILE
export NODEIRA_PROFILE="$base/restored"
target/debug/nodeira-desktop --restore-vault "$snapshot"
start
python3 - "$source_profile" "$NODEIRA_PROFILE" <<'PY'
import sqlite3, sys
def records(profile):
    db = sqlite3.connect(profile + "/workspace.sqlite3")
    return (db.execute("SELECT body FROM workspace_layout").fetchall(),
            db.execute("SELECT id,body FROM local_pages ORDER BY id").fetchall())
assert records(sys.argv[1]) == records(sys.argv[2])
print("Reopened restored vault with identical pages, settings and layout")
PY
kill "$pid"
wait "$pid" || true
pid=
# Even if launched with credentials, this profile must refuse to start sync.
if NODEIRA_SYNC_TOKEN=00000000000000000000000000000000 timeout 8 target/debug/nodeira-desktop >"$base/rejected.log" 2>&1; then exit 1; fi
grep -q 'Restored vaults are offline' "$base/rejected.log"
python3 test-portable.py "$snapshot"

# Both import flags must show a review before adding anything to the vault.
export NODEIRA_PROFILE="$base/batch"
mkdir "$base/Keep"
printf '%s' '{"title":"Weekend trip","isPinned":true,"labels":[{"name":"Travel"}],"listContent":[{"text":"Take camera","isChecked":true},{"text":"Check train times","isChecked":false}],"attachments":[{"filePath":"recording.ogg"}]}' > "$base/Keep/note.json"
printf 'audio' > "$base/Keep/recording.ogg"
printf '%s' '{"isTrashed":true}' > "$base/Keep/deleted.json"
printf '%s' '{"title":"Private","textContent":"Leave this out"}' > "$base/Keep/private.json"
start --import-keep "$base/Keep"

xdotool mousemove --window "$win" 143 414 click 1
sleep .3
xdotool mousemove --window "$win" 186 253 click 1
sleep 1
python3 - "$NODEIRA_PROFILE" <<'PY'
import json,sqlite3,sys,pathlib
root=pathlib.Path(sys.argv[1])
db=sqlite3.connect(root/'workspace.sqlite3')
pages={j["title"]:j for (b,) in db.execute("SELECT body FROM local_pages") for j in [json.loads(b)["editor"]]}
assert sorted(pages)==["Weekend trip","recording.ogg"],pages.keys()
p=pages["Weekend trip"]
assert p['properties']['tags']==['Travel'] and p['properties']['pinned']
assert [b['props']['checked'] for b in p['blocks']]==[True,False]
assert (root/'files'/pages['recording.ogg']['id']).read_bytes()==b'audio'
print('Keep import and private note exclusion verified')
PY
kill "$pid"
wait "$pid" || true
mkdir -p "$base/notes/nested"
printf '# New project\n\n- [ ] review draft\n' > "$base/notes/nested/Plans.md"
start --import-markdown "$base/notes"
xdotool key Escape
sleep .5
kill "$pid"
wait "$pid" || true
python3 - "$NODEIRA_PROFILE" <<'PY'
import sqlite3,sys
db=sqlite3.connect(sys.argv[1]+"/workspace.sqlite3")
assert db.execute("SELECT count(*) FROM local_pages").fetchone()==(2,)
PY
start --import-markdown "$base/notes"
xdotool mousemove --window "$win" 186 253 click 1
sleep .8
python3 - "$NODEIRA_PROFILE" <<'PY'
import json,sqlite3,sys
db=sqlite3.connect(sys.argv[1]+"/workspace.sqlite3")
pages=[json.loads(b)["editor"] for (b,) in db.execute("SELECT body FROM local_pages")]
assert len(pages)==3
[p]=[page for page in pages if page["title"]=="Plans"]
assert [b["kind"] for b in p["blocks"]]==["core.heading","core.check"]
print("Markdown folder cancellation and confirmed import verified")
PY
