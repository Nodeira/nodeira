#!/usr/bin/env bash
# Drive only a private X server and accessibility bus, never the user's session.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
home=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/nodeira-gtk.XXXXXXXX")
trap 'rm -rf -- "$home"' EXIT
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright}"
export HOME="$home" XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share"
export XDG_CACHE_HOME="$home/.cache" XDG_RUNTIME_DIR="$home" GSETTINGS_BACKEND=memory
export NO_AT_BRIDGE=0 LANG=C.UTF-8 ACCESSIBILITY_ENABLED=1 GTK_MODULES=atk-bridge
unset WAYLAND_DISPLAY AT_SPI_BUS_ADDRESS DBUS_SESSION_BUS_ADDRESS
xvfb-run -a dbus-run-session -- sh -ec '
  gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \
    --method org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled "<true>" >/dev/null
  openbox >/dev/null 2>&1 &
  if [ "${NODEIRA_TEST_ORCA:-}" = 1 ]; then
    # Read speech events from this private session without using host audio.
    export PULSE_SERVER="unix:$HOME/no-audio" PIPEWIRE_REMOTE=private-null
    export ALSA_CONFIG_PATH="$HOME/asound.conf" SPEECHD_ADDRESS="unix_socket:$HOME/speech-dispatcher/speechd.sock"
    echo "pcm.!default { type null }" >"$ALSA_CONFIG_PATH"
    orca --debug --debug-file "$HOME/orca.log" >"$HOME/orca-out" 2>&1 &
    reader=$!
    trap "kill $reader 2>/dev/null || true" EXIT
    sleep 2
    kill -0 "$reader"
  fi
  node ops/test-native-browser.cjs "$HOME"
  if [ "${NODEIRA_TEST_ORCA:-}" = 1 ]; then
    kill "$reader"
    wait "$reader" || true
    trap - EXIT
    for name in "Local Markdown editor" "Note body" "Search notes" "Switch page" "Command palette" "New page, 2 of " "Quick capture" "Heading 1, 2 of "; do
      grep -F "SPEECH OUTPUT:" "$HOME/orca.log" | grep -Fq "$name" || {
        echo "Missing Orca announcement for $name" >&2
        exit 1
      }
    done
    echo "Orca editor, navigation and command announcements passed"
  fi
' 2>"$home/session.log" || { tail -40 "$home/session.log"; exit 1; }
