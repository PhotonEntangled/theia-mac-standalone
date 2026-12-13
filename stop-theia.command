#!/bin/bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH"

ROOT="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$ROOT/logs/hud.pid" ]; then
  kill "$(cat "$ROOT/logs/hud.pid")" 2>/dev/null || true
  rm -f "$ROOT/logs/hud.pid"
fi
pkill -f "local_voice.py" 2>/dev/null || true
(cd "$ROOT/spine" && docker compose stop) || true
echo "THEIA stopped."