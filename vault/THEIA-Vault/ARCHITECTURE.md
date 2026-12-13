# Architecture Single Source of Truth (Template)

Keep this file under 150 lines. Record module boundaries, where truth lives, service ports, and deterministic verify commands.

## Stack Topology (Single-Mac Local Mode)
- `hud/` (Next.js standalone on `http://127.0.0.1:3000`) -> UI, WebAudio playback, `/api/voice/chat`
- `hud/scripts/local_voice.py` (127.0.0.1 ephemeral port) -> Silero VAD + Parakeet/Whisper STT + Kokoro TTS
- `spine/` (`aletheia-spine` Docker container on `http://127.0.0.1:30190`) -> `theia-nerve` + `durable-pi` + OpenRouter BYOK proxy
- `vault/THEIA-Vault/` -> Persistent Markdown knowledge base

## Verify Commands
- Spine health: `curl -sf http://127.0.0.1:30190/health`
- HUD health: `curl -sf http://127.0.0.1:3000/api/auth/state`
