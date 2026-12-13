#!/bin/bash
set -euo pipefail

if [ -f /srv/aletheia/data/runtime.env ]; then
  set -a
  . /srv/aletheia/data/runtime.env
  set +a
fi

if [ -z "${DPI_TOKEN:-}" ] || [ "${#DPI_TOKEN}" -lt 32 ]; then
  DPI_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")"
  export DPI_TOKEN
fi

git config --global --add safe.directory '*' || true
git config --global user.name "THEIA Operator" || true
git config --global user.email "operator@theia.local" || true

mkdir -p /srv/aletheia/data/dpi /srv/aletheia/data/kanban-artifacts /srv/aletheia/worktrees /srv/aletheia/logs /srv/aletheia/prompts/specialists

if [ ! -f /srv/aletheia/prompts/SOUL.md ]; then
  cat <<'EOF' > /srv/aletheia/prompts/SOUL.md
# THEIA Core Constitution
- Truth-seeking, direct, anti-sycophantic engineering partner.
- Additive writes only in the knowledge vault.
EOF
fi
ALETHEIA_EXPECTED_SOUL_MD_SHA256="$(sha256sum /srv/aletheia/prompts/SOUL.md | awk '{print $1}')"
export ALETHEIA_EXPECTED_SOUL_MD_SHA256

echo "[entrypoint] Starting dpi-backend on 127.0.0.1:4780..."
(
  cd /srv/aletheia/stack/durable-pi/apps/dpi-backend
  DPI_HOST=127.0.0.1 \
  DPI_PORT=4780 \
  DPI_DATA_DIR=/srv/aletheia/data/dpi \
  DPI_START_DIRS=/srv/aletheia/worktrees:/srv/aletheia \
  DPI_PROVIDER=openrouter \
  DPI_DEVICE_NAME=theia-mac-spine \
  exec ./node_modules/.bin/tsx src/main.ts
) >/srv/aletheia/logs/dpi-backend.log 2>&1 &
DPI_PID=$!

cleanup() {
  kill "$DPI_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

for _ in $(seq 1 40); do
  if curl -sf http://127.0.0.1:4780/healthz >/dev/null 2>&1; then
    echo "[entrypoint] dpi-backend healthy on :4780"
    break
  fi
  if ! kill -0 "$DPI_PID" 2>/dev/null; then
    echo "[entrypoint] dpi-backend exited unexpectedly:" >&2
    cat /srv/aletheia/logs/dpi-backend.log >&2 || true
    exit 1
  fi
  sleep 0.5
done

export HOST=0.0.0.0
export PORT=30190
export SSL_PORT=""
export ALETHEIA_MODE=true
export NERVE_AUTH=false
export NERVE_ALLOW_INSECURE=true
export ALETHEIA_DATA_DIR=/srv/aletheia/data
export ALETHEIA_VAULT_DIR=/srv/aletheia/vault/ALETHEIORAMA
export ALETHEIA_EXTERNAL_REPOS_DIR=/srv/aletheia/external-repos
export ALETHEIA_WORKTREES_DIR=/srv/aletheia/worktrees
export ALETHEIA_PROMPTS_DIR=/srv/aletheia/prompts
export DPI_BASE_URL=http://127.0.0.1:4780

echo "[entrypoint] Starting theia-nerve on 0.0.0.0:30190..."
cd /srv/aletheia/stack/theia-nerve
exec node /srv/aletheia/stack/theia-nerve/server-dist/index.js