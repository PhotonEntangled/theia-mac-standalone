#!/bin/bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/opt/homebrew/opt/python@3.12/libexec/bin:/Library/Frameworks/Python.framework/Versions/3.12/bin:/usr/local/bin:$PATH"

ROOT="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$ROOT/logs"

if ! curl -sf http://127.0.0.1:30190/health >/dev/null 2>&1; then
  echo "Starting local Aletheia Spine on 127.0.0.1:30190..."
  bash "$ROOT/spine/reload-spine.sh"
  for _ in $(seq 1 30); do
    if curl -sf http://127.0.0.1:30190/health >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

if ! curl -sf http://127.0.0.1:3000/api/auth/state >/dev/null 2>&1; then
  echo "Starting THEIA HUD on http://127.0.0.1:3000..."
  set -a
  [ -f "$ROOT/hud/.env.local" ] && source "$ROOT/hud/.env.local"
  set +a
  export PORT=3000
  export HOSTNAME=127.0.0.1

  SERVER_JS=""
  for cand in \
    "$ROOT/hud/.next/build-prod/standalone/server.js" \
    "$ROOT/hud/.next/build/standalone/server.js" \
    "$ROOT/hud/.next/standalone/server.js"
  do
    if [ -f "$cand" ]; then
      SERVER_JS="$cand"
      break
    fi
  done

  if [ -n "$SERVER_JS" ]; then
    (
      cd "$(dirname "$SERVER_JS")"
      nohup node server.js >"$ROOT/logs/hud.log" 2>&1 &
      echo $! >"$ROOT/logs/hud.pid"
    )
  else
    (
      cd "$ROOT/hud"
      nohup npx next start -H 127.0.0.1 -p 3000 >"$ROOT/logs/hud.log" 2>&1 &
      echo $! >"$ROOT/logs/hud.pid"
    )
  fi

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