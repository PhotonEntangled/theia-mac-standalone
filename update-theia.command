#!/bin/bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/opt/homebrew/opt/python@3.12/libexec/bin:/Library/Frameworks/Python.framework/Versions/3.12/bin:/usr/local/bin:$PATH"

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

write_status "updating" "Syncing updated code (keeping API keys and Vault safe)..."
if [ -d "$EXTRACTED/spine/ctx/theia-nerve" ]; then
  rsync -a --delete --exclude 'node_modules' --exclude 'server-dist' "$EXTRACTED/spine/ctx/theia-nerve/" "$ROOT/spine/ctx/theia-nerve/"
fi
for f in native-spine.sh reload-spine.sh; do
  [ -f "$EXTRACTED/spine/$f" ] && cp -f "$EXTRACTED/spine/$f" "$ROOT/spine/$f"
done

rsync -a --delete \
  --exclude '.env*' \
  --exclude 'node_modules' \
  --exclude '.next' \
  --exclude '.local-voice.json' \
  --exclude '.active-proxy*' \
  --exclude 'logs' \
  "$EXTRACTED/hud/" "$ROOT/hud/"

cp -f "$EXTRACTED/VERSION.json" "$ROOT/VERSION.json"
cp -f "$EXTRACTED"/*.command "$ROOT/" 2>/dev/null || true
cp -f "$EXTRACTED"/*.html "$ROOT/" 2>/dev/null || true
cp -f "$EXTRACTED"/*.md "$ROOT/" 2>/dev/null || true
chmod +x "$ROOT"/*.command "$ROOT/spine"/*.sh 2>/dev/null || true

write_status "updating" "Rebuilding Spine..."
(
  cd "$ROOT/spine/ctx/theia-nerve"
  npm install --no-audit --no-fund
  npm run build:server
)

write_status "updating" "Rebuilding THEIA interface..."
(
  cd "$ROOT/hud"
  npm install --no-audit --no-fund
  npm run build:next
)

write_status "updating" "Restarting THEIA..."
bash "$ROOT/stop-theia.command" || true
write_status "done" "Updated to $(node -p "JSON.parse(require('fs').readFileSync('$ROOT/VERSION.json','utf8')).version")!"
bash "$ROOT/start-theia.command" --no-browser