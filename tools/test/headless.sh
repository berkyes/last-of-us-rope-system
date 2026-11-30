#!/bin/sh
# Headless checks of the running dev page (python tools/serve.py 5182 must be up). Git Bash on Windows.
#   sh tools/test/headless.sh shot  <out.png> "<query>" [w,h]   screenshot (default 1280,800)
#   sh tools/test/headless.sh probe "<query>"                    the JSON the page writes when ?t= freezes it
#   sh tools/test/headless.sh errors "<query>"                   console errors
# The game runs with ?demo (autopilot, fixed 1/60 s steps) and ?t=<seconds> (freeze there), on a virtual clock.
CHROME="${CHROME:-/c/Program Files/Google/Chrome/Application/chrome.exe}"
PORT="${PORT:-5182}"
PAGE="${PAGE:-}"
PROF="$(cygpath -w "${TEMP:-/tmp}/rope-chrome-profile")"
run() { "$CHROME" --headless=new --disable-gpu-sandbox --use-angle=swiftshader --enable-unsafe-swiftshader --user-data-dir="$PROF" --virtual-time-budget="${BUDGET:-60000}" "$@"; }
url() { echo "http://localhost:$PORT/$PAGE?$1"; }
case "$1" in
  shot) run --window-size="${4:-1280,800}" --hide-scrollbars --screenshot="$(cygpath -w "$2")" "$(url "$3")" 2>/dev/null ;;
  probe) run --window-size=640,400 --dump-dom "$(url "$2")" 2>/dev/null | python -c "import sys,re,html; d=sys.stdin.read(); m=re.search(r'<pre id=\"probe\"[^>]*>(.*?)</pre>', d, re.S); e=re.findall(r'<pre id=\"jserr\"[^>]*>(.*?)</pre>', d, re.S); print(html.unescape(m.group(1)) if m else 'NO PROBE (%d bytes of DOM)' % len(d)); [print('JS ERROR:', html.unescape(x)) for x in e]" ;;
  errors) run --window-size=640,400 --enable-logging=stderr --v=0 --dump-dom "$(url "$2")" 2>&1 >/dev/null | grep "CONSOLE" | grep -v "GL Driver" ;;
  *) sed -n '2,6p' "$0" ;;
esac
# Always also run:  sh tools/test/headless.sh probe "probe=3"
#   the REAL frame loop (no autopilot, real timestamps) for 3 frames. player / cam must be numbers, nanResets 0.
#   (The autopilot uses a fixed 1/60 s step and so cannot catch timestep bugs: a negative first frame once blanked the screen.)
