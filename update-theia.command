#!/bin/bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/opt/homebrew/opt/python@3.12/libexec/bin:/Library/Frameworks/Python.framework/Versions/3.12/bin:/usr/local/bin:/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH"

ROOT="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$ROOT/logs"
LOG_FILE="$ROOT/logs/update.log"
STATUS_FILE="$ROOT/logs/update-status.json"
exec >"$LOG_FILE" 2>&1

write_status() {
  local st="$1"
  local msg="$2"
  node -e "
    const fs = require('fs');
    fs.writeFileSync(process.argv[1], JSON.stringify({
      state: process.argv[2],
      message: process.argv[3],
      updatedAt: Date.now()
    }, null, 2));
  " "$STATUS_FILE" "$st" "$msg"
}

on_err() {
  write_status "error" "Update failed — check logs/update.log"
}
trap on_err ERR

write_status "updating" "Checking release bundle..."

REPO="$(node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(v.repo||'PhotonEntangled/theia-mac-standalone');" "$ROOT/VERSION.json")"
BRANCH="$(node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(v.branch||'main');" "$ROOT/VERSION.json")"

GH_TOK=""
if [ -f "$ROOT/hud/.env.local" ]; then
  GH_TOK="$(grep -E '^(GITHUB_TOKEN|GH_TOKEN)=' "$ROOT/hud/.env.local" | head -n1 | cut -d= -f2- | tr -d '"' | tr -d "'" || true)"
fi

TMP_DIR="/tmp/theia-update-$$"
mkdir -p "$TMP_DIR"
cleanup_tmp() { rm -rf "$TMP_DIR"; }
trap cleanup_tmp EXIT

TARBALL="$TMP_DIR/release.tar.gz"
write_status "updating" "Downloading update from GitHub..."
if [ -n "$GH_TOK" ]; then
  curl -fsSL -H "Authorization: token $GH_TOK" "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" -o "$TARBALL"
else
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" -o "$TARBALL"
fi

tar -xzf "$TARBALL" -C "$TMP_DIR"
EXTRACTED="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n1)"
if [ -z "$EXTRACTED" ] || [ ! -d "$EXTRACTED/hud" ]; then
  echo "Invalid update archive layout."
  exit 1
fi

dir_hash() {
  find "$1" -type f -print0 2>/dev/null | sort -z | xargs -0 shasum -a 256 2>/dev/null | shasum -a 256 | awk '{print $1}'
}

SPINE_BEFORE="$(dir_hash "$ROOT/spine/ctx")$(shasum -a 256 "$ROOT/spine/Dockerfile" "$ROOT/spine/entrypoint.sh" 2>/dev/null | shasum -a 256 | awk '{print $1}')"
LOCK_BEFORE="$(shasum -a 256 "$ROOT/hud/package-lock.json" 2>/dev/null | awk '{print $1}' || true)"

write_status "updating" "Syncing updated code (keeping API keys and Vault safe)..."
if [ -d "$EXTRACTED/spine/ctx" ]; then
  rsync -a --delete "$EXTRACTED/spine/ctx/" "$ROOT/spine/ctx/"
  cp -f "$EXTRACTED/spine/Dockerfile" "$ROOT/spine/Dockerfile"
  cp -f "$EXTRACTED/spine/entrypoint.sh" "$ROOT/spine/entrypoint.sh"
  cp -f "$EXTRACTED/spine/docker-compose.yml" "$ROOT/spine/docker-compose.yml"
fi

rsync -a --delete \
  --exclude '.env*' \
  --exclude 'node_modules' \
  --exclude '.next' \
  --exclude '.local-voice.json' \
  --exclude '.active-proxy*' \
  --exclude 'logs' \
  "$EXTRACTED/hud/" "$ROOT/hud/"

SPINE_AFTER="$(dir_hash "$ROOT/spine/ctx")$(shasum -a 256 "$ROOT/spine/Dockerfile" "$ROOT/spine/entrypoint.sh" 2>/dev/null | shasum -a 256 | awk '{print $1}')"
LOCK_AFTER="$(shasum -a 256 "$ROOT/hud/package-lock.json" 2>/dev/null | awk '{print $1}' || true)"

if [ "$SPINE_BEFORE" != "$SPINE_AFTER" ]; then
  write_status "updating" "Rebuilding Spine container..."
  (cd "$ROOT/spine" && docker compose up -d --build)
fi

if [ ! -d "$ROOT/hud/node_modules" ] || [ "$LOCK_BEFORE" != "$LOCK_AFTER" ]; then
  write_status "updating" "Installing updated HUD packages..."
  (cd "$ROOT/hud" && npm install)
fi

write_status "updating" "Rebuilding THEIA interface..."
(cd "$ROOT/hud" && npm run build:next)

cp -f "$EXTRACTED/VERSION.json" "$ROOT/VERSION.json"
cp -f "$EXTRACTED"/*.command "$ROOT/" 2>/dev/null || true
cp -f "$EXTRACTED"/*.html "$ROOT/" 2>/dev/null || true
cp -f "$EXTRACTED"/*.md "$ROOT/" 2>/dev/null || true
chmod +x "$ROOT"/*.command

write_status "updating" "Restarting THEIA..."
if [ -f "$ROOT/logs/hud.pid" ]; then
  kill "$(cat "$ROOT/logs/hud.pid")" 2>/dev/null || true
  rm -f "$ROOT/logs/hud.pid"
fi
pkill -f "local_voice.py" 2>/dev/null || true

write_status "done" "Update installed cleanly."
bash "$ROOT/start-theia.command" --no-browser