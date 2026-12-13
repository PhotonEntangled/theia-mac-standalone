# THEIA — Single-Mac Starter Bundle

Run THEIA (HUD + Local Voice + `theia-nerve` + `durable-pi` Spine) completely on a single Mac (Apple Silicon M1–M4 or Intel, macOS 13+) using your own OpenRouter API key.

## Prerequisites
1. **Docker Desktop for Mac** (running)
2. **Node.js 20+** (`brew install node` or nodejs.org)
3. **Python 3.10–3.12** (`brew install python@3.12`)
4. **OpenRouter API Key** (`https://openrouter.ai/keys`)

## First-Time Setup
Double-click `setup-mac.command` (or run `bash setup-mac.command` in Terminal).
It will:
- Ask for your `OPENROUTER_API_KEY` and display name, writing `spine/.env` and `hud/.env.local`.
- Create `~/Library/Application Support/AletheiaDesktop/voice-venv` and download the public Kokoro-82M voice + Parakeet/Silero speech models.
- Build and start the `aletheia-spine` Docker container on `http://127.0.0.1:30190`.
- Install and build the Next.js HUD in `hud/`.

## Daily Use
- **Start:** Double-click `start-theia.command` (or run `bash start-theia.command`). Opens THEIA at `http://127.0.0.1:3000`.
- **Stop:** Double-click `stop-theia.command`.

## Troubleshooting
- If macOS Gatekeeper blocks double-clicking `.command` files, run: `chmod +x *.command && xattr -dr com.apple.quarantine .`
- Check HUD logs at `logs/hud.log` and Spine logs via `docker logs aletheia-spine`.
