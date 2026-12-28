#!/bin/bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/logs"
if [ -f "$ROOT/logs/spine.pid" ]; then
  OLD_PID="$(cat "$ROOT/logs/spine.pid" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    kill "$OLD_PID" 2>/dev/null || true
    sleep 1
  fi
fi
nohup bash "$ROOT/spine/native-spine.sh" >"$ROOT/logs/spine.log" 2>&1 &
echo $! >"$ROOT/logs/spine.pid"