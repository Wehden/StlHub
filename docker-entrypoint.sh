#!/bin/sh
# One long-lived Xvfb for the whole container, rather than xvfb-run per render.
#
# OpenSCAD needs an X display to rasterise the PNG preview (the STL path does
# not). Starting a server per invocation costs ~0.3s on every generation and
# leaks lock files under contention; a single display avoids both.
set -eu

DISPLAY_NUM="${DISPLAY#:}"
LOCKFILE="/tmp/.X${DISPLAY_NUM}-lock"

if [ ! -e "$LOCKFILE" ]; then
    Xvfb "$DISPLAY" -screen 0 1280x1024x24 -nolisten tcp >/dev/null 2>&1 &
    # Wait for the display to accept connections before the app can render.
    i=0
    while [ ! -e "$LOCKFILE" ] && [ "$i" -lt 50 ]; do
        i=$((i + 1))
        sleep 0.1
    done
    if [ ! -e "$LOCKFILE" ]; then
        echo "warning: Xvfb did not come up on $DISPLAY; PNG previews will fail" >&2
    fi
fi

exec "$@"
