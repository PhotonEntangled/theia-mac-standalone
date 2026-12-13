#!/bin/bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/opt/homebrew/opt/python@3.12/libexec/bin:/Library/Frameworks/Python.framework/Versions/3.12/bin:/usr/local/bin:/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH"

ROOT="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$ROOT/logs"

if ! docker info >/dev/null 2>&1 && [ -d "/Applications/Docker.app" ]; then
  echo "Starting Docker Desktop..."
  open -a Docker || true
  for _ in $(seq 1 30); do
    if docker info >/dev/null 2>&1; then
      break
    fi
    sleep 2
  done
fi

echo "Starting Aletheia Spine container..."
(cd "$ROOT/spine" && docker compose up -d)

for _ in $(seq 1 30); do
  if curl -sf http://127.0.0.1:30190/health >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if ! curl -sf http://127.0.0.1:3000/api/auth/state >/dev/null 2>&1; then
  echo "Starting THEIA HUD on http://127.0.0.1:3000..."
  set -a
  [ -f "$ROOT/hud/.env.local" ] && source "$ROOT/hud/.env.local"
  set +a
  export PORT=3000
  export HOSTNAME=127.0.0.1
  (
    cd "$ROOT/hud/.next/build/standalone"
    nohup node server.js >"$ROOT/logs/hud.log" 2>&1 &
    echo $! >"$ROOT/logs/hud.pid"
  )
  for _ in $(seq 1 25); do
    if curl -sf http://127.0.0.1:3000/api/auth/state >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

if [ "${1:-}" != "--no-browser" ]; then
  if [ -d "/Applications/Google Chrome.app" ]; then
    open -a "Google Chrome" --args --app="http://127.0.0.1:3000"
  elif [ -d "/Applications/Brave Browser.app" ]; then
    open -a "Brave Browser" --args --app="http://127.0.0.1:3000"
  else
    open "http://127.0.0.1:3000"
  fi
fi