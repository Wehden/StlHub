#!/bin/sh
set -eu

# /tmp is an emptyDir and survives a container restart. A lock file alone is
# not evidence of a live display; verify an actual connection before reuse.
DISPLAY="${DISPLAY:-:99}"
export DISPLAY
DISPLAY_NUM="${DISPLAY#:}"
case "$DISPLAY_NUM" in *[!0-9]*|'') echo "Expected a local numeric DISPLAY" >&2; exit 1;; esac
LOCKFILE="/tmp/.X${DISPLAY_NUM}-lock"
if ! xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; then
    if [ -f "$LOCKFILE" ]; then
        PID=$(tr -d '[:space:]' < "$LOCKFILE")
        case "$PID" in
            *[!0-9]*|'') ;;
            *) if kill -0 "$PID" 2>/dev/null; then
                echo "Display lock belongs to live PID $PID but display is unreachable" >&2
                exit 1
            fi ;;
        esac
    fi
    rm -f "$LOCKFILE" "/tmp/.X11-unix/X${DISPLAY_NUM}"
    Xvfb "$DISPLAY" -screen 0 1280x1024x24 -nolisten tcp &
    XVFB_PID=$!
    i=0
    until xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; do
        if ! kill -0 "$XVFB_PID" 2>/dev/null || [ "$i" -ge 50 ]; then
            echo "Xvfb failed to accept connections on $DISPLAY" >&2
            exit 1
        fi
        i=$((i + 1))
        sleep 0.1
    done
fi
exec "$@"
