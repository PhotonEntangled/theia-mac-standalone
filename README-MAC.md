# THEIA — Single-Mac Starter Bundle (Zero-Docker)

Run THEIA (HUD + Local Voice + native `theia-nerve` Spine) completely on a single Mac (Apple Silicon M1–M4 or Intel, macOS 13+) using your own OpenRouter API key — no Docker required.

## Prerequisites
1. **Node.js 22+ LTS** (`brew install node` or https://nodejs.org/)
2. **Python 3.10–3.12** (optional, for local voice: `brew install python@3.12` or https://www.python.org/downloads/macos/)
3. **OpenRouter API Key** (`https://openrouter.ai/keys`)

## First-Time Setup
Right-click `setup-mac.command` -> **Open** -> **Open** (or run `bash setup-mac.command` in Terminal).
It will:
- Create `spine/.env`, `spine/data/runtime.env`, and `hud/.env.local`.
- Create `~/Library/Application Support/AletheiaDesktop/voice-venv` and download the public Kokoro-82M voice + Parakeet/Silero speech models (if Python 3 is installed).
- Build and launch the native Node.js Aletheia Spine on `http://127.0.0.1:30190`.
- Install and build the Next.js HUD in `hud/`.

## Daily Use
- **Start:** Double-click `start-theia.command` (or run `bash start-theia.command`). Opens THEIA at `http://127.0.0.1:3000`.
- **Stop:** Double-click `stop-theia.command`.
- **Update:** Click the top-bar **UPDATE** button in THEIA, or double-click `update-theia.command`.

## Troubleshooting
- If macOS Gatekeeper blocks double-clicking `.command` files, run: `chmod +x *.command spine/*.sh && xattr -dr com.apple.quarantine .`
- Check HUD logs at `logs/hud.log` and Spine logs at `logs/spine.log`.
