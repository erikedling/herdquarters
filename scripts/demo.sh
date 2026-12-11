#!/usr/bin/env bash
# Starts the Herdquarters demo office from scratch (see DEMO.md). A second run
# stops the first and starts over. Never touches the installed app or its data.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/demo.sh [options]

  --muted             no sound (for rehearsing; the real demo has sound on)
  --name NAME         the presenter's name in the office (default: Fredrik)
  --place office      the plain office instead of today's seasonal visit
  --beat N|ID         start at beat N (1-based) or a beat id, e.g. --beat alert
  --size WxH          window size, e.g. --size 1920x1080 (default 1280x860)
  --fullscreen        start in full screen
  --indicator         show the beat indicator from the start (Cmd+Shift+B toggles it)
  --autoplay SECS     go to the next beat every SECS seconds
  --settings JSON     extra settings, e.g. '{"style":"modern","scale":1}'
  --data DIR          scratch folder (default: $TMPDIR/herdquarters-demo)
  --foreground        stay attached and print the log here
  --stop              only stop a running demo
  -h, --help          this help
EOF
}

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRATCH="${TMPDIR:-/tmp}"; SCRATCH="${SCRATCH%/}/herdquarters-demo"
NAME="Fredrik"; PLACE=""; BEAT=""; SIZE=""; FULL=""; IND=""; AUTO=""; EXTRA=""; MUTED=""; FG=""; STOP_ONLY=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --muted) MUTED=1 ;;
    --name) NAME="$2"; shift ;;
    --place) PLACE="$2"; shift ;;
    --beat) BEAT="$2"; shift ;;
    --size) SIZE="$2"; shift ;;
    --fullscreen) FULL=1 ;;
    --indicator) IND=1 ;;
    --autoplay) AUTO="$2"; shift ;;
    --settings) EXTRA="$2"; shift ;;
    --data) SCRATCH="$2"; shift ;;
    --foreground) FG=1 ;;
    --stop) STOP_ONLY=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "demo.sh: unknown option $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

case "$SCRATCH" in
  ""|/|"$HOME"|"$HOME/") echo "demo.sh: refusing scratch folder '$SCRATCH'" >&2; exit 2 ;;
  *"/Library/Application Support/agent-office"*|*"/Library/Application Support/Herdquarters"*|*"/Applications/Herdquarters.app"*)
    echo "demo.sh: the scratch folder must not be the app's own folder" >&2; exit 2 ;;
esac

ELECTRON="$ROOT/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
PIDFILE="$SCRATCH/demo.pid"

# Only a process started from this checkout's Electron counts as the demo, so
# the installed Herdquarters (its own Electron) is never stopped.
stop_demo() {
  [[ -f "$PIDFILE" ]] || return 0
  local pid; pid="$(cat "$PIDFILE")"
  if [[ -n "$pid" ]] && ps -p "$pid" -o command= 2>/dev/null | grep -qF "$ELECTRON"; then
    echo "Stopping the running demo (pid $pid)…"
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 50); do ps -p "$pid" >/dev/null 2>&1 || break; sleep 0.1; done
    ps -p "$pid" >/dev/null 2>&1 && kill -9 "$pid" 2>/dev/null || true
  fi
  rm -f "$PIDFILE"
}

stop_demo
[[ -n "$STOP_ONLY" ]] && exit 0

if [[ ! -x "$ELECTRON" ]]; then
  echo "Installing packages in $ROOT (first run)…"
  (cd "$ROOT" && npm ci --no-audit --no-fund)
fi
node "$ROOT/scripts/brand.js" >/dev/null 2>&1 || true

# Fresh scratch data and a fresh app profile, every run.
if [[ -d "$SCRATCH" && ! -f "$SCRATCH/.herdquarters-demo-root" && -n "$(ls -A "$SCRATCH" 2>/dev/null)" ]]; then
  echo "demo.sh: $SCRATCH exists and is not a demo folder; pick another with --data" >&2; exit 2
fi
rm -rf "$SCRATCH/data" "$SCRATCH/profile"
mkdir -p "$SCRATCH/data" "$SCRATCH/profile"
touch "$SCRATCH/.herdquarters-demo-root"

SETTINGS="$(node -e '
  const [root, place, extra] = process.argv.slice(1);
  const s = { orchRoot: root };
  if (place === "office") Object.assign(s, { seasonal: false, location: "office" });
  else if (place) Object.assign(s, { seasonal: false, location: place });
  if (extra) Object.assign(s, JSON.parse(extra));
  console.log(JSON.stringify(s));
' "$SCRATCH/data/code" "$PLACE" "$EXTRA")"

export OFFICE_DEMO=1
export OFFICE_DEMO_DATA="$SCRATCH/data"
export OFFICE_USER_DATA="$SCRATCH/profile"
export OFFICE_DEMO_NAME="$NAME"
export OFFICE_DEMO_CONTROL="$SCRATCH/control"
export OFFICE_DEV_SETTINGS="$SETTINGS"
[[ -n "$BEAT" ]] && export OFFICE_DEMO_BEAT="$BEAT"
[[ -n "$SIZE" ]] && export OFFICE_DEMO_SIZE="$SIZE"
[[ -n "$FULL" ]] && export OFFICE_DEMO_FULLSCREEN=1
[[ -n "$IND" ]] && export OFFICE_DEMO_INDICATOR=1
[[ -n "$AUTO" ]] && export OFFICE_DEMO_AUTOPLAY="$AUTO"
ARGS=()
[[ -n "$MUTED" ]] && { export OFFICE_DEMO_MUTED=1; ARGS+=(--mute-audio); }
# Keep the demo's own herdr socket path off the real one, in case anything ever asks.
export HERDR_SOCKET="$SCRATCH/no-herdr.sock"

LOG="$SCRATCH/demo.log"
cd "$ROOT"
if [[ -n "$FG" ]]; then
  "$ELECTRON" "$ROOT" ${ARGS[@]+"${ARGS[@]}"} 2>&1 | tee "$LOG" &
  sleep 0.5
  pgrep -f -n "$ELECTRON $ROOT" > "$PIDFILE" || true
  wait
else
  nohup "$ELECTRON" "$ROOT" ${ARGS[@]+"${ARGS[@]}"} > "$LOG" 2>&1 &
  echo $! > "$PIDFILE"
  echo "Demo started (pid $(cat "$PIDFILE")). Log: $LOG"
  echo "Keys: Cmd+Shift+→ / PageDown next · Cmd+Shift+← / PageUp back · Cmd+Shift+0 start over · Cmd+Shift+B beat indicator"
fi
