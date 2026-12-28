#!/bin/bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/opt/homebrew/opt/python@3.12/libexec/bin:/Library/Frameworks/Python.framework/Versions/3.12/bin:/usr/local/bin:$PATH"

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

echo "============================================"
echo "  THEIA — Zero-Docker Mac Automatic Setup"
echo "============================================"
echo ""

# 1. Node.js 22+ check
NODE_OK=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "$NODE_MAJOR" -ge 22 ]; then
    NODE_OK=1
  fi
fi
if [ "$NODE_OK" -ne 1 ]; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing Node.js 22+ via Homebrew..."
    brew install node
  else
    echo "Node.js 22+ LTS is required. Opening nodejs.org — download the green LTS macOS installer (.pkg) and run it."
    open "https://nodejs.org/" || true
    read -r -p "Press Enter here after Node.js finishes installing..." _
    export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
  fi
fi

# 2. Python 3.10-3.12 check (optional for local voice)
PYTHON_OK=0
if command -v python3 >/dev/null 2>&1; then
  PYTHON_OK=1
else
  if command -v brew >/dev/null 2>&1; then
    echo "Installing Python 3.12 via Homebrew..."
    brew install python@3.12 && PYTHON_OK=1 || PYTHON_OK=0
  else
    echo "Python 3.12 enables free local voice (optional). Opening python.org — download the macOS installer (.pkg) and run it."
    open "https://www.python.org/downloads/macos/" || true
    read -r -p "Press Enter after Python installs (or just press Enter to skip local voice for now)..." _
    export PATH="/opt/homebrew/opt/python@3.12/libexec/bin:/Library/Frameworks/Python.framework/Versions/3.12/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
    command -v python3 >/dev/null 2>&1 && PYTHON_OK=1 || PYTHON_OK=0
  fi
fi

mkdir -p "$ROOT/spine/data" "$ROOT/logs" "$ROOT/vault/THEIA-Vault"
if [ ! -f "$ROOT/spine/.env" ]; then
  printf 'OPENROUTER_API_KEY=\n' > "$ROOT/spine/.env"
fi
if [ ! -f "$ROOT/spine/data/runtime.env" ]; then
  printf '# Managed automatically by THEIA Paste Receiver\n' > "$ROOT/spine/data/runtime.env"
fi
if [ ! -f "$ROOT/hud/.env.local" ]; then
  cat <<EOF > "$ROOT/hud/.env.local"
JARVIS_LOCAL_OWNER_MODE=true
NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE=true
NEXT_PUBLIC_THEIA_STANDALONE=true
THEIA_UPDATE_REPO=PhotonEntangled/theia-mac-standalone
JARVIS_AI_PROXY=http://127.0.0.1:30190/api/aletheia/v1
ALETHEIA_BASE_URL=http://127.0.0.1:30190
JARVIS_DATA_DIR=$HOME/Library/Application Support/AletheiaDesktop
EOF
fi

if [ "$PYTHON_OK" -eq 1 ]; then
  VOICE_DIR="$HOME/Library/Application Support/AletheiaDesktop"
  VENV_DIR="$VOICE_DIR/voice-venv"
  KOKORO_DIR="$VOICE_DIR/voice-models/kokoro"
  mkdir -p "$VOICE_DIR" "$KOKORO_DIR"

  set +e
  if [ ! -x "$VENV_DIR/bin/python" ]; then
    echo "[1/4] Creating local voice Python environment..."
    python3 -m venv "$VENV_DIR"
  fi
  echo "[2/4] Installing local voice packages (Kokoro TTS + Parakeet/Whisper STT + Silero VAD)..."
  "$VENV_DIR/bin/pip" install --upgrade pip >/dev/null 2>&1
  "$VENV_DIR/bin/pip" install --no-cache-dir numpy uvicorn starlette kokoro-onnx faster-whisper onnx-asr silero-vad torch huggingface_hub
  VOICE_PIP_RC=$?
  echo "[3/4] Downloading public Kokoro-82M voice models..."
  [ -f "$KOKORO_DIR/kokoro-v1.0.int8.onnx" ] || curl -fL -o "$KOKORO_DIR/kokoro-v1.0.int8.onnx" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx"
  [ -f "$KOKORO_DIR/kokoro-v1.0.onnx" ] || curl -fL -o "$KOKORO_DIR/kokoro-v1.0.onnx" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx"
  [ -f "$KOKORO_DIR/voices-v1.0.bin" ] || curl -fL -o "$KOKORO_DIR/voices-v1.0.bin" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin"
  set -e
  if [ "${VOICE_PIP_RC:-0}" -ne 0 ]; then
    echo "Notice: Local voice package install had a warning, so typed chat + cloud AI will still work immediately."
  fi
else
  echo "[1-3/4] Python 3 not found — skipping local voice (typed chat + cloud AI work immediately)."
fi

echo "[4/4] Building native Aletheia Spine and THEIA HUD (first run takes ~2-4 minutes)..."
chmod +x "$ROOT"/*.command "$ROOT/spine"/*.sh 2>/dev/null || true
(cd "$ROOT/spine/ctx/theia-nerve" && npm install --no-audit --no-fund && npm run build:server)
(cd "$ROOT/hud" && npm install --no-audit --no-fund && npm run build:next)

echo ""
echo "Setup complete! Launching THEIA now..."
echo "Once THEIA opens, click PASTE at the top and paste your OpenRouter key (sk-or-v1-...)."
exec bash "$ROOT/start-theia.command"