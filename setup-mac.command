#!/bin/bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/opt/homebrew/opt/python@3.12/libexec/bin:/Library/Frameworks/Python.framework/Versions/3.12/bin:/usr/local/bin:/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH"

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

echo "============================================"
echo "  THEIA — Single-Mac Automatic Installer"
echo "============================================"
echo ""

# 1. Docker Desktop check / auto-start
if ! command -v docker >/dev/null 2>&1; then
  echo "Docker Desktop is not installed yet."
  echo "Opening the Docker Desktop download page..."
  open "https://www.docker.com/products/docker-desktop/" || true
  read -r -p "Install Docker Desktop, open it once, and press Enter here to continue..." _
  export PATH="/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH"
fi

if ! docker info >/dev/null 2>&1; then
  if [ -d "/Applications/Docker.app" ]; then
    echo "Starting Docker Desktop..."
    open -a Docker || true
    for _ in $(seq 1 30); do
      if docker info >/dev/null 2>&1; then
        break
      fi
      echo "Waiting for Docker Desktop to finish starting..."
      sleep 2
    done
  fi
fi

if ! docker info >/dev/null 2>&1; then
  echo "ERROR: Docker Desktop is still not running. Open Docker Desktop from Applications, wait for the whale icon to settle, then double-click setup-mac.command again."
  read -r -p "Press Enter to close..." _
  exit 1
fi

# 2. Node.js 20+ check
NODE_OK=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "$NODE_MAJOR" -ge 20 ]; then
    NODE_OK=1
  fi
fi
if [ "$NODE_OK" -ne 1 ]; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing Node.js via Homebrew..."
    brew install node
  else
    echo "Node.js 20+ is needed. Opening nodejs.org — download the green LTS macOS installer (.pkg) and run it."
    open "https://nodejs.org/" || true
    read -r -p "Press Enter here after Node.js finishes installing..." _
    export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
  fi
fi

# 3. Python 3.10-3.12 check
if ! command -v python3 >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing Python 3.12 via Homebrew..."
    brew install python@3.12
  else
    echo "Python 3.12 is needed for local voice. Opening python.org — download the macOS installer (.pkg) and run it."
    open "https://www.python.org/downloads/macos/" || true
    read -r -p "Press Enter here after Python finishes installing..." _
    export PATH="/opt/homebrew/opt/python@3.12/libexec/bin:/Library/Frameworks/Python.framework/Versions/3.12/bin:/usr/local/bin:$PATH"
  fi
fi

mkdir -p "$ROOT/spine/data" "$ROOT/logs"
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
JARVIS_AI_PROXY=http://127.0.0.1:30190/api/aletheia/v1
ALETHEIA_BASE_URL=http://127.0.0.1:30190
JARVIS_DATA_DIR=$HOME/Library/Application Support/AletheiaDesktop
EOF
fi

VOICE_DIR="$HOME/Library/Application Support/AletheiaDesktop"
VENV_DIR="$VOICE_DIR/voice-venv"
KOKORO_DIR="$VOICE_DIR/voice-models/kokoro"
mkdir -p "$VOICE_DIR" "$KOKORO_DIR"

if [ ! -x "$VENV_DIR/bin/python" ]; then
  echo "[1/4] Creating local voice Python environment..."
  python3 -m venv "$VENV_DIR"
fi

echo "[2/4] Installing local voice packages (Kokoro TTS + Parakeet/Whisper STT + Silero VAD)..."
"$VENV_DIR/bin/pip" install --upgrade pip >/dev/null
"$VENV_DIR/bin/pip" install --no-cache-dir numpy uvicorn starlette kokoro-onnx faster-whisper onnx-asr silero-vad torch huggingface_hub

echo "[3/4] Downloading public Kokoro-82M voice models..."
[ -f "$KOKORO_DIR/kokoro-v1.0.int8.onnx" ] || curl -fL -o "$KOKORO_DIR/kokoro-v1.0.int8.onnx" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx"
[ -f "$KOKORO_DIR/kokoro-v1.0.onnx" ] || curl -fL -o "$KOKORO_DIR/kokoro-v1.0.onnx" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx"
[ -f "$KOKORO_DIR/voices-v1.0.bin" ] || curl -fL -o "$KOKORO_DIR/voices-v1.0.bin" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin"

echo "[4/4] Building local Aletheia Spine container and THEIA HUD (first run takes ~2-4 minutes)..."
(cd "$ROOT/spine" && docker compose up -d --build)
(cd "$ROOT/hud" && npm install && npm run build:next)

chmod +x "$ROOT/start-theia.command" "$ROOT/stop-theia.command" "$ROOT/setup-mac.command"
echo ""
echo "Setup complete! Launching THEIA now..."
echo "Once THEIA opens, paste your OpenRouter key (sk-or-v1-...) into the PASTE RECEIVER box."
exec bash "$ROOT/start-theia.command"