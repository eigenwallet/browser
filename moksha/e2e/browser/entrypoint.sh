#!/bin/sh
set -eu

: "${WEBDRIVER_PORT:?WEBDRIVER_PORT is required}"
size="${SCREEN_SIZE:-1440x1050}"

display="$WEBDRIVER_PORT"
Xvfb ":$display" -screen 0 "${size}x24" -nolisten tcp &
xvfb=$!
export DISPLAY=":$display"

tries=0
until [ -S "/tmp/.X11-unix/X$display" ]; do
    tries=$((tries + 1))
    [ "$tries" -le 100 ] || { echo "Xvfb did not start" >&2; exit 1; }
    sleep 0.1
done

recorder=
if [ "${RECORD:-0}" = 1 ]; then
    ffmpeg -loglevel error -nostdin -f x11grab -framerate 8 -video_size "$size" -i "$DISPLAY" \
        -c:v libx264 -preset veryfast -crf 30 -pix_fmt yuv420p \
        -movflags frag_keyframe+empty_moov+default_base_moof \
        /output/browser.mp4 &
    recorder=$!
fi

if [ -d /opt/chromedriver ]; then
    /opt/chromedriver/chromedriver --port="$WEBDRIVER_PORT" --enable-chrome-logs &
else
    geckodriver --host 127.0.0.1 --port "$WEBDRIVER_PORT" --binary /usr/bin/firefox-esr &
fi
driver=$!

stop() {
    kill "$driver" 2>/dev/null || true
    if [ -n "$recorder" ]; then
        kill -INT "$recorder" 2>/dev/null || true
        wait "$recorder" || true
    fi
    kill "$xvfb" 2>/dev/null || true
    exit 0
}
trap stop TERM INT

wait "$driver"
