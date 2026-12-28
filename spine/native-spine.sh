#!/bin/bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/spine/data" "$ROOT/spine/prompts/specialists" "$ROOT/vault/THEIA-Vault" "$ROOT/logs"

if [ -f "$ROOT/spine/data/runtime.env" ]; then
  set -a
  . "$ROOT/spine/data/runtime.env"
  set +a
fi
if [ -f "$ROOT/spine/.env" ]; then
  set -a
  . "$ROOT/spine/.env"
  set +a
fi

if [ ! -f "$ROOT/spine/prompts/SOUL.md" ]; then
  cat <<'EOF' > "$ROOT/spine/prompts/SOUL.md"
# THEIA Core Constitution
- Truth-seeking, direct, helpful local coordinator.
- Additive writes only in the knowledge vault.
EOF
fi
if [ -f "$ROOT/spine/ctx/theia-nerve/prompts/POLICY.md" ] && [ ! -f "$ROOT/spine/prompts/POLICY.md" ]; then
  cp -f "$ROOT/spine/ctx/theia-nerve/prompts/POLICY.md" "$ROOT/spine/prompts/POLICY.md"
fi

export HOST=127.0.0.1
export PORT=30190
export SSL_PORT=""
export ALETHEIA_MODE=true
export NERVE_AUTH=false
export NERVE_ALLOW_INSECURE=true
export ALETHEIA_DATA_DIR="$ROOT/spine/data"
export ALETHEIA_VAULT_DIR="$ROOT/vault/THEIA-Vault"
export ALETHEIA_PROMPTS_DIR="$ROOT/spine/prompts"
export ALETHEIA_WORKTREES_DIR="$ROOT/spine/data/worktrees"
mkdir -p "$ALETHEIA_WORKTREES_DIR"

cd "$ROOT/spine/ctx/theia-nerve"
exec node "$ROOT/spine/ctx/theia-nerve/server-dist/index.js"