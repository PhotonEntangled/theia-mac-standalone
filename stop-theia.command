#!/bin/bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$PATH"

ROOT="$(cd "$(dirname "$0")" && pwd)"
for pidfile in "$ROOT/logs/hud.pid" "$ROOT/logs/spine.pid"; do
  if [ -f "$pidfile" ]; then
    PID="$(cat "$pidfile" 2>/dev/null || true)"
    if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
      kill "$PID" 2>/dev/null || true
    fi
    rm -f "$pidfile"
  fi
done
pkill -f "local_voice.py" 2>/dev/null || true
echo "THEIA stopped."